import { drizzle } from "drizzle-orm/neon-serverless";
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import * as schema from "@shared/db-schema";

// Configure Neon for WebSocket support
neonConfig.webSocketConstructor = ws;

// Configure for Replit's internal database
if (process.env.DATABASE_URL?.includes('helium')) {
  neonConfig.useSecureWebSocket = false;
  neonConfig.pipelineTLS = false;
  neonConfig.pipelineConnect = false;
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be set");
}

const pool = new Pool({ 
  connectionString: process.env.DATABASE_URL,
});

export const db = drizzle(pool, { schema });
