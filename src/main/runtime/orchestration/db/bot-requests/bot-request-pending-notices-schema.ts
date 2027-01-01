// Boot agentSession RPCs claim these notices; the schema stays with the database class's own chunk.
export const BOT_REQUEST_PENDING_NOTICE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_request_pending_notices (
  message_id  TEXT PRIMARY KEY,
  noticed_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`
