import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { randomUUID } from 'node:crypto'
import type SyncDatabase from '../../sqlite/sync-database'
import { openVersionedCacheDatabase } from '../../sqlite/versioned-cache-database'
import { MAX_TEXT_TASK_REQUEST_MESSAGES } from '../../ai-vault/parsing/text-task-request-sessions'
import { hasCjk } from './session-search-cjk'
import { PARTIAL_FILE_CURSOR } from './session-search-file-cursor'
import { quoteFtsTerm } from '../query/session-search-query-planner'
import type { AiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { TEXT_TASK_PROMPT_OPENINGS } from '#shared/text-generation/text-task-prompt-openings'

// Cache transcript content verbatim; outbound snippet policy belongs at the transport boundary.

// Bump to discard and rebuild this transcript-derived cache.
export const SESSION_SEARCH_SCHEMA_VERSION = 9
export const CJK_SEARCH_FILES_VERSION = 5

// Keep paths and C++ intact; omit # so #123 also matches 123.
const TOKENIZER = `tokenize="unicode61 tokenchars '_.-/+'"`

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  -- Never reuse IDs while orphaned messages may still reference the deleted session.
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,
  session_id TEXT NOT NULL,
  -- OpenCode sessions share a store path here; files.path holds the unique synthetic candidate.
  file_path TEXT NOT NULL,
  codex_home TEXT,
  title TEXT NOT NULL,
  cwd TEXT,
  cwd_key TEXT,
  branch TEXT,
  created_at TEXT,
  updated_at TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  subagent_source TEXT,
  resume_command TEXT NOT NULL,
  -- Chained digest of the first N messages; only uncapped digests identify a whole transcript.
  content_hash TEXT,
  content_hash_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sessions_agent ON sessions(agent);
CREATE INDEX IF NOT EXISTS sessions_updated_at ON sessions(updated_at);
CREATE INDEX IF NOT EXISTS sessions_cwd_key ON sessions(cwd_key);
CREATE TABLE IF NOT EXISTS files(
  path TEXT PRIMARY KEY,
  dev INTEGER,
  ino INTEGER,
  byte_offset INTEGER NOT NULL,
  mtime_ms REAL NOT NULL,
  size_bytes INTEGER,
  session_row_id INTEGER,
  -- current covers the recorded stat; due needs a whole read; failed did not commit.
  state TEXT NOT NULL DEFAULT 'current',
  fail_count INTEGER NOT NULL DEFAULT 0,
  -- Retry held-out failures only after the source mtime changes.
  failed_mtime_ms REAL,
  -- SHA-256 of bytes [0, byte_offset); lets a reread after restart append instead of replace.
  prefix_hash TEXT
);
CREATE INDEX IF NOT EXISTS files_mtime ON files(mtime_ms);
CREATE INDEX IF NOT EXISTS files_session_mtime ON files(session_row_id, mtime_ms);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY,
  session_row_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  ts TEXT,
  text_truncated INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS messages_session ON messages(session_row_id);
-- Conversation scope filters user/assistant columns within this table.
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  user_text, assistant_text, tool_text, identifiers, ${TOKENIZER}, detail=full
);
`
// Reread transcripts indexed before a parser fix once, without a schema bump. A partial cursor
// forces a whole read without counting as due, so unreachable roots cannot hold the index in
// indexing. Past failures are cleared, or a held-out file would never be reread. The pending gate is
// the outer loop, so later opens skip the sessions lookup.
function filesRepairSql(versionKey: string, agent: AiVaultAgent, pathGlob?: string): string {
  return sessionFilesRepairSql(versionKey, `sessions.agent = '${agent}'`, pathGlob)
}

function sessionFilesRepairSql(
  versionKey: string,
  sessionsWhere: string,
  pathGlob?: string
): string {
  return `
UPDATE files SET byte_offset = ${PARTIAL_FILE_CURSOR},
  state = CASE state WHEN 'failed' THEN 'current' ELSE state END, fail_count = 0, failed_mtime_ms = NULL
WHERE ${pathGlob ? `path GLOB '${pathGlob}' AND ` : ''}session_row_id IN (
  SELECT sessions.id
  FROM (SELECT 1 WHERE NOT EXISTS (
    SELECT 1 FROM meta WHERE key = '${versionKey}' AND value = '1'
  )) AS pending CROSS JOIN sessions
  WHERE ${sessionsWhere}
);
INSERT INTO meta(key, value) VALUES ('${versionKey}', '1')
ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE meta.value <> excluded.value;
`
}
// ^ anchors each phrase to the column start, so the FTS index finds the runs without a scan.
const TEXT_TASK_OPENING_MATCH = `user_text: (${TEXT_TASK_PROMPT_OPENINGS.map(
  (opening) => `^${quoteFtsTerm(opening)}`
).join(' OR ')})`
const FILES_REPAIR_SQL =
  // Grok transcripts indexed before the synthetic-turn filter.
  filesRepairSql('grok_files_version', 'grok') +
  // Grok transcripts whose prompt was cut by an İ before <user_query>.
  filesRepairSql('grok_query_unicode_files_version', 'grok') +
  // Pi transcripts indexed before session_info names became titles.
  filesRepairSql('pi_title_files_version', 'pi') +
  // CodeBuddy transcripts indexed before first-prompt titles were normalized.
  filesRepairSql('codebuddy_title_files_version', 'codebuddy') +
  // Pi and OMP transcripts indexed before thinking block text was searchable.
  filesRepairSql('pi_thinking_files_version', 'pi') +
  filesRepairSql('omp_thinking_files_version', 'omp') +
  // Legacy JSON message bodies were omitted before their separate part files were read.
  filesRepairSql('opencode_json_parts_files_version', 'opencode', '*.json') +
  // Copilot transcripts indexed before synthetic memory/autopilot turns were skipped.
  filesRepairSql('copilot_synthetic_turn_files_version', 'copilot') +
  // Copilot transcripts indexed before subagent turns were skipped.
  filesRepairSql('copilot_subagent_files_version', 'copilot') +
  // Droid transcripts indexed before user_only/llm_only messages were skipped.
  filesRepairSql('droid_visibility_files_version', 'droid') +
  // Antigravity transcripts indexed before leading Orca context blocks were stripped.
  filesRepairSql('antigravity_orca_context_files_version', 'antigravity') +
  // Jcode transcripts indexed before injected <system-reminder> messages were skipped.
  filesRepairSql('jcode_system_reminder_files_version', 'jcode') +
  // OpenCode transcripts indexed before text added for the model only was skipped.
  filesRepairSql('opencode_synthetic_text_files_version', 'opencode') +
  // Kimi transcripts that joined an interrupted reply to the next one or counted blank replies.
  filesRepairSql('kimi_interrupted_reply_files_version', 'kimi') +
  // Cursor transcripts whose title retained injected <timestamp>/<user_query> wrappers.
  sessionFilesRepairSql(
    'cursor_metadata_title_files_version',
    `sessions.agent = 'cursor' AND sessions.title LIKE '<%'`
  ) +
  // Orca journal FTS captures before the messageCount fix saved message_count = 0.
  sessionFilesRepairSql(
    'orca_journal_message_count_files_version',
    'sessions.message_count = 0',
    '*#orca-journal:*'
  ) +
  // Orca journal rows indexed before /clear filtering kept pre-clear turns and empty cleared shells.
  sessionFilesRepairSql('orca_journal_context_clear_files_version', '1 = 1', '*#orca-journal:*') +
  // Codex titles that kept the context Codex puts before the typed request.
  sessionFilesRepairSql(
    'codex_request_context_files_version',
    `sessions.agent = 'codex' AND (sessions.title LIKE '#%' OR sessions.title LIKE '<%')`
  ) +
  sessionFilesRepairSql(
    'codex_environment_context_files_version',
    `sessions.agent = 'codex' AND sessions.title GLOB '<environment_context> <cwd>*'`
  ) +
  // Claude titles taken from harness markup such as <command-name> or <local-command-caveat>.
  sessionFilesRepairSql(
    'claude_harness_title_files_version',
    `sessions.agent = 'claude' AND sessions.title LIKE '<%'`
  ) +
  // Claude sessions titled with a teammate's status JSON.
  sessionFilesRepairSql(
    'claude_teammate_status_title_files_version',
    `sessions.agent = 'claude' AND sessions.title LIKE '{%'`
  ) +
  // Handed-off sessions titled with the opening of Orca's hand-off prompt.
  sessionFilesRepairSql(
    'handed_off_title_files_version',
    `sessions.title LIKE 'Continue work from the prior Orca session%'`
  ) +
  sessionFilesRepairSql(
    'next_message_title_files_version',
    `sessions.title LIKE 'The saved chat history below provides context%'`
  ) +
  // Bot chats titled with the recent-chats list or worker warning Orca puts before the request.
  sessionFilesRepairSql(
    'recent_chats_title_files_version',
    `sessions.title LIKE '[Orca: your other chats active%' OR sessions.title LIKE '[Orca: Worker status%'`
  ) +
  // Bot chats titled with the live-work list Orca sends alone when no other chat is recent.
  sessionFilesRepairSql(
    'live_work_title_files_version',
    `sessions.title LIKE '[Orca: your live work now%'`
  ) +
  // Claude titles opening with editor context, and Codex titles holding a `!` command's record.
  sessionFilesRepairSql(
    'injected_block_title_files_version',
    `(sessions.agent = 'claude' AND (sessions.title LIKE '<ide_%' OR sessions.title LIKE '<terminal name=%' OR sessions.title LIKE '<browser%')) OR (sessions.agent = 'codex' AND sessions.title LIKE '<user_shell_command>%')`
  ) +
  // Untitled Kiro CLI transcripts indexed with the generated title before the first-Prompt fallback.
  sessionFilesRepairSql(
    'kiro_cli_prompt_title_files_version',
    `sessions.agent = 'kiro' AND sessions.title LIKE 'Kiro %'`
  ) +
  // Claude transcripts indexed with the synthetic "No response requested." reply after an interrupt.
  sessionFilesRepairSql(
    'claude_synthetic_reply_files_version',
    `sessions.agent = 'claude' AND sessions.id IN (
    SELECT messages.session_row_id FROM messages_fts JOIN messages ON messages.id = messages_fts.rowid
    WHERE messages_fts MATCH 'assistant_text: ^"No response requested."'
  )`
  ) +
  // Antigravity transcripts indexed with a user turn the model invented after its reply.
  sessionFilesRepairSql(
    'antigravity_invented_user_turn_files_version',
    `sessions.agent = 'antigravity' AND sessions.id IN (
    SELECT messages.session_row_id FROM messages_fts JOIN messages ON messages.id = messages_fts.rowid
    WHERE messages_fts MATCH 'assistant_text: "USER_REQUEST_WAIT_END"'
  )`
  ) +
  // Antigravity subagent transcripts indexed as top-level sessions, which have no user turn; the
  // reread drops them.
  sessionFilesRepairSql(
    'antigravity_subagent_files_version',
    `sessions.agent = 'antigravity' AND NOT EXISTS (
    SELECT 1 FROM messages WHERE messages.session_row_id = sessions.id AND messages.role = 'user'
  )`
  ) +
  // One-shot text task runs indexed before search skipped them; the reread drops them. Match the
  // first user message, not the title: agents such as OpenCode store a generated title.
  sessionFilesRepairSql(
    'text_task_files_version',
    `sessions.message_count <= ${MAX_TEXT_TASK_REQUEST_MESSAGES} AND sessions.id IN (
    SELECT messages.session_row_id FROM messages_fts JOIN messages ON messages.id = messages_fts.rowid
    WHERE messages_fts MATCH '${TEXT_TASK_OPENING_MATCH.replaceAll("'", "''")}' AND messages.id = (
      SELECT min(id) FROM messages AS first
      WHERE first.session_row_id = messages.session_row_id AND first.role = 'user'
    )
  )`
  ) +
  // Isolated Antigravity slots and journal rows indexed before task-folder roots resolved their cwd.
  sessionFilesRepairSql(
    'antigravity_slot_task_folder_cwd_files_version',
    `sessions.agent = 'antigravity'`,
    '*agy-sessions*'
  ) +
  sessionFilesRepairSql(
    'antigravity_fallback_slot_task_folder_cwd_files_version',
    `sessions.agent = 'antigravity'`,
    '*[/\\].gemini[/\\]sessions[/\\]*'
  ) +
  sessionFilesRepairSql('orca_journal_task_folder_cwd_files_version', '1 = 1', '*#orca-journal:*')

// Node 22 truncates SQLite function arguments at NUL. JSON escaping the
// affected fields retains every CJK character for the writer's predicate.
function cjkRepairMatch(
  field: 'f.user_text' | 'f.assistant_text' | 's.title' | 'sessions.title'
): string {
  return `search_has_cjk(CASE WHEN instr(${field}, char(0)) THEN json_quote(${field}) ELSE ${field} END)`
}

export const CJK_SCHEDULE_PENDING_SQL = `
INSERT OR IGNORE INTO cjk_rebuild_sessions(id)
  SELECT DISTINCT m.session_row_id
  FROM cjk_unchecked_messages p
  CROSS JOIN messages m
  CROSS JOIN messages_fts f
  WHERE m.id = p.id AND f.rowid = m.id
    AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = m.session_row_id
      AND (${cjkRepairMatch('f.user_text')} OR ${cjkRepairMatch('f.assistant_text')}
        OR ${cjkRepairMatch('s.title')}));
DELETE FROM cjk_unchecked_messages;
`

// A pre-CJK writer can run after a downgrade. Its insert leaves a ticket; current writers
// clear theirs only after writing both the original text and its shadow.
const CJK_SEARCH_REPAIR_SQL = `
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS cjk_unchecked_messages(id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS cjk_rebuild_sessions(id INTEGER PRIMARY KEY);
-- Grant a fresh retry budget only when the first repair ticket is inserted.
-- Reopening the index or rediscovering a queued session must not reset failures.
CREATE TRIGGER IF NOT EXISTS cjk_retry_failed_file AFTER INSERT ON cjk_rebuild_sessions BEGIN
  UPDATE files SET state = 'current', fail_count = 0, failed_mtime_ms = NULL
  WHERE session_row_id = NEW.id AND state = 'failed';
END;
CREATE TRIGGER IF NOT EXISTS cjk_track_message AFTER INSERT ON messages
WHEN NEW.role IN ('user', 'assistant') BEGIN
  INSERT OR REPLACE INTO cjk_unchecked_messages(id) VALUES (NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS cjk_forget_message AFTER DELETE ON messages BEGIN
  DELETE FROM cjk_unchecked_messages WHERE id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS cjk_forget_session AFTER DELETE ON sessions BEGIN
  DELETE FROM cjk_rebuild_sessions WHERE id = OLD.id;
END;
DROP TRIGGER IF EXISTS cjk_schedule_rebuild;
INSERT OR IGNORE INTO cjk_unchecked_messages(id)
  SELECT m.id FROM (SELECT 1 WHERE NOT EXISTS (
    SELECT 1 FROM meta WHERE key = 'cjk_search_files_version' AND value = '${CJK_SEARCH_FILES_VERSION}'
  )) AS pending CROSS JOIN messages m WHERE m.role IN ('user', 'assistant');
INSERT OR IGNORE INTO cjk_rebuild_sessions(id)
  SELECT sessions.id FROM (SELECT 1 WHERE NOT EXISTS (
    SELECT 1 FROM meta WHERE key = 'cjk_search_files_version' AND value = '${CJK_SEARCH_FILES_VERSION}'
  )) AS pending CROSS JOIN sessions WHERE ${cjkRepairMatch('sessions.title')};
${CJK_SCHEDULE_PENDING_SQL}
INSERT OR REPLACE INTO meta(key, value) VALUES ('cjk_search_files_version', '${CJK_SEARCH_FILES_VERSION}');
COMMIT;
`

export function openSessionSearchDatabase(path: string): SyncDatabase {
  return openVersionedCacheDatabase(path, {
    version: SESSION_SEARCH_SCHEMA_VERSION,
    sql: `${SCHEMA_SQL}${FILES_REPAIR_SQL}`,
    afterSchema: (db) => {
      db.function('search_has_cjk', (text) => (typeof text === 'string' && hasCjk(text) ? 1 : 0))
      db.exec(CJK_SEARCH_REPAIR_SQL)
      db.prepare(
        `INSERT OR IGNORE INTO meta(key, value) VALUES
          ('index_incarnation', ?), ('index_maintenance_generation', '0')`
      ).run(randomUUID())
      // Each small commit adds an FTS segment; wider merges mean fewer levels rewriting it (#36666).
      db.prepare("INSERT INTO messages_fts(messages_fts, rank) VALUES ('automerge', 8)").run()
      // Older Cursor rows omitted the file-time fallback; repair metadata without rereading transcripts.
      db.exec(`
        UPDATE sessions SET updated_at = (
          SELECT strftime('%Y-%m-%dT%H:%M:%fZ', CAST(files.mtime_ms AS INTEGER) / 1000.0, 'unixepoch')
          FROM files WHERE files.path = sessions.file_path AND files.session_row_id = sessions.id
        )
        WHERE agent = 'cursor' AND updated_at IS NULL
          AND EXISTS (SELECT 1 FROM files WHERE files.path = sessions.file_path
            AND files.session_row_id = sessions.id);
        PRAGMA analysis_limit = 400;
        PRAGMA optimize = 0x10002;
      `)
    }
  })
}

/** Async lock retries keep scanner/server deadlines responsive after all workers have retired. */
export async function removeSessionSearchDatabaseAsync(path: string): Promise<void> {
  if (path === ':memory:') {
    return
  }
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    await removeTree(`${path}${suffix}`)
  }
}
