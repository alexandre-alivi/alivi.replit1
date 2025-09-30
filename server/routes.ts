import type { Express } from "express";
import { createServer, type Server } from "http";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { Pool } from "@neondatabase/serverless";
import { db } from "./db";
import { dentalOrders, insertDentalOrderSchema } from "@shared/db-schema";
import { createUser, verifyLogin, requireAuth, getUserById } from "./auth";
import { eq, desc, sql, and, like } from "drizzle-orm";
import { z } from "zod";

const PgSession = connectPgSimple(session);

export async function registerRoutes(app: Express): Promise<Server> {
  // Configure session store
  const sessionStore = new PgSession({
    pool: new Pool({ connectionString: process.env.DATABASE_URL! }),
    tableName: "session",
    createTableIfMissing: true,
  });

  app.use(
    session({
      store: sessionStore,
      secret: process.env.SESSION_SECRET || "dental-lab-secret-key-change-in-production",
      resave: false,
      saveUninitialized: false,
      cookie: {
        secure: process.env.NODE_ENV === "production",
        httpOnly: true,
        maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
      },
    })
  );

  // Authentication routes
  app.post("/api/auth/register", async (req, res) => {
    try {
      const { username, password, email, fullName } = req.body;
      
      if (!username || !password) {
        return res.status(400).json({ message: "Username and password are required" });
      }

      const user = await createUser({ username, password, email, fullName });
      req.session.userId = user.id;
      
      res.json({
        id: user.id,
        username: user.username,
        email: user.email,
        fullName: user.fullName,
      });
    } catch (error: any) {
      if (error.code === "23505") { // Unique constraint violation
        return res.status(400).json({ message: "Username already exists" });
      }
      res.status(500).json({ message: "Failed to create user" });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { username, password } = req.body;
      
      if (!username || !password) {
        return res.status(400).json({ message: "Username and password are required" });
      }

      const user = await verifyLogin(username, password);
      if (!user) {
        return res.status(401).json({ message: "Invalid username or password" });
      }

      req.session.userId = user.id;
      
      res.json({
        id: user.id,
        username: user.username,
        email: user.email,
        fullName: user.fullName,
      });
    } catch (error) {
      res.status(500).json({ message: "Login failed" });
    }
  });

  app.post("/api/auth/logout", (req, res) => {
    req.session.destroy((err) => {
      if (err) {
        return res.status(500).json({ message: "Logout failed" });
      }
      res.json({ message: "Logged out successfully" });
    });
  });

  app.get("/api/auth/me", async (req, res) => {
    if (!req.session.userId) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    const user = await getUserById(req.session.userId);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    res.json({
      id: user.id,
      username: user.username,
      email: user.email,
      fullName: user.fullName,
    });
  });

  // Dental order routes
  app.post("/api/dental-orders", async (req, res) => {
    try {
      const validatedData = insertDentalOrderSchema.parse(req.body);
      
      // Generate unique order number
      const orderNumber = `ORD-${Date.now()}-${Math.random().toString(36).substr(2, 9).toUpperCase()}`;
      
      const [dentalOrder] = await db
        .insert(dentalOrders)
        .values({
          ...validatedData,
          orderNumber,
          status: "pending",
        })
        .returning();
      
      res.json({ success: true, order: dentalOrder });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ 
          success: false, 
          error: error.errors[0].message 
        });
      }
      console.error("Error creating dental order:", error);
      res.status(500).json({ 
        success: false, 
        error: "Failed to create dental order" 
      });
    }
  });

  app.get("/api/dental-orders", async (req, res) => {
    try {
      const { status, search, limit = "50", offset = "0" } = req.query;
      
      let query = db.select().from(dentalOrders);
      const conditions = [];

      if (status && typeof status === "string") {
        conditions.push(eq(dentalOrders.status, status));
      }

      if (search && typeof search === "string") {
        conditions.push(
          sql`(
            ${dentalOrders.orderNumber} ILIKE ${`%${search}%`} OR
            ${dentalOrders.patientName} ILIKE ${`%${search}%`} OR
            ${dentalOrders.patientId} ILIKE ${`%${search}%`}
          )`
        );
      }

      if (conditions.length > 0) {
        query = query.where(and(...conditions)) as any;
      }

      const orders = await query
        .orderBy(desc(dentalOrders.createdAt))
        .limit(parseInt(limit as string))
        .offset(parseInt(offset as string));

      // Get total count
      const [{ count }] = await db
        .select({ count: sql<number>`count(*)` })
        .from(dentalOrders);

      res.json({ 
        success: true, 
        orders,
        total: Number(count),
        limit: parseInt(limit as string),
        offset: parseInt(offset as string),
      });
    } catch (error) {
      console.error("Error fetching dental orders:", error);
      res.status(500).json({ 
        success: false, 
        error: "Failed to fetch dental orders" 
      });
    }
  });

  app.get("/api/dental-orders/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      
      const [order] = await db
        .select()
        .from(dentalOrders)
        .where(eq(dentalOrders.id, id))
        .limit(1);

      if (!order) {
        return res.status(404).json({ 
          success: false, 
          error: "Order not found" 
        });
      }

      res.json({ success: true, order });
    } catch (error) {
      console.error("Error fetching dental order:", error);
      res.status(500).json({ 
        success: false, 
        error: "Failed to fetch dental order" 
      });
    }
  });

  app.patch("/api/dental-orders/:id/status", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { status } = req.body;

      if (!["pending", "in_progress", "completed", "cancelled"].includes(status)) {
        return res.status(400).json({ 
          success: false, 
          error: "Invalid status" 
        });
      }

      const [updatedOrder] = await db
        .update(dentalOrders)
        .set({ 
          status, 
          updatedAt: new Date(),
        })
        .where(eq(dentalOrders.id, id))
        .returning();

      if (!updatedOrder) {
        return res.status(404).json({ 
          success: false, 
          error: "Order not found" 
        });
      }

      res.json({ success: true, order: updatedOrder });
    } catch (error) {
      console.error("Error updating dental order status:", error);
      res.status(500).json({ 
        success: false, 
        error: "Failed to update order status" 
      });
    }
  });

  const httpServer = createServer(app);
  return httpServer;
}
