import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'

const COPILOT_SESSION_STORE_SCHEMA = `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    cwd TEXT,
    repository TEXT,
    host_type TEXT,
    branch TEXT,
    summary TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE assistant_usage_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    turn_index INTEGER,
    agent_id TEXT,
    parent_tool_call_id TEXT,
    model TEXT NOT NULL,
    copilot_usage_model TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    reasoning_tokens INTEGER,
    total_nano_aiu INTEGER,
    request_multiplier REAL,
    duration_ms INTEGER,
    time_to_first_token_ms INTEGER,
    output_ttft_ms REAL,
    inter_token_latency_ms INTEGER,
    initiator TEXT,
    api_endpoint TEXT,
    reasoning_effort TEXT,
    finish_reason TEXT,
    content_filter_triggered INTEGER,
    token_details_json TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    event_id TEXT
  );
`

export type CopilotUsageFixtureEvent = {
  sessionId: string
  cwd?: string
  eventId?: string
  model?: string
  copilotUsageModel?: string
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
  createdAt?: string
}

export function writeCopilotUsageDatabase(
  dbPath: string,
  events: CopilotUsageFixtureEvent[]
): void {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(COPILOT_SESSION_STORE_SCHEMA)
    const insertSession = db.prepare(`INSERT OR IGNORE INTO sessions (id, cwd) VALUES (?, ?)`)
    const insertEvent = db.prepare(
      `INSERT INTO assistant_usage_events (
         session_id, event_id, model, copilot_usage_model, input_tokens, output_tokens,
         cache_read_tokens, cache_write_tokens, reasoning_tokens, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const sessions = new Map<string, string | null>()
    for (const event of events) {
      sessions.set(event.sessionId, event.cwd ?? null)
    }
    for (const [sessionId, cwd] of sessions) {
      insertSession.run(sessionId, cwd)
    }
    for (const event of events) {
      insertEvent.run(
        event.sessionId,
        event.eventId ?? null,
        event.model ?? 'gpt-test',
        event.copilotUsageModel ?? null,
        event.inputTokens ?? 0,
        event.outputTokens ?? 0,
        event.cacheReadTokens ?? 0,
        event.cacheWriteTokens ?? 0,
        event.reasoningTokens ?? 0,
        event.createdAt ?? '2026-05-01T10:00:00.000Z'
      )
    }
  } finally {
    db.close()
  }
}
