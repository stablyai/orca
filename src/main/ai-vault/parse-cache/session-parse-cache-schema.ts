// Bump for row-layout or cached-semantic changes; each version keeps its own database file.
export const SESSION_PARSE_CACHE_SCHEMA_VERSION = 11

export const SESSION_PARSE_CACHE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rows(
  path TEXT PRIMARY KEY,
  mtime_ms REAL NOT NULL,
  size_bytes INTEGER,
  platform TEXT NOT NULL,
  -- JSON, validated on read like any other untrusted file content.
  sidecar TEXT,
  session TEXT NOT NULL,
  skipped_records TEXT NOT NULL,
  -- Wall-clock ms the transcript was last parsed or found still on disk. Rows
  -- past an age are re-checked, which is what ends a row whose transcript was
  -- deleted outside Orca.
  seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rows_seen_at ON rows(seen_at);
`

// Reparse rows cached before a parser fix once, without a schema bump. The pending gate is the
// outer loop, so later opens skip the rows scan.
function rowsRepairSql(versionKey: string, rowFilter: string): string {
  return `DELETE FROM rows WHERE rowid IN (SELECT rows.rowid FROM (SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM meta WHERE key = '${versionKey}' AND value = '1')) AS pending CROSS JOIN rows WHERE ${rowFilter});
INSERT OR REPLACE INTO meta(key, value) VALUES ('${versionKey}', '1');\n`
}

const ROWS_REPAIR_ENTRIES: readonly [versionKey: string, rowFilter: string][] = [
  ['grok_rows_version', "rows.path GLOB '*[/\\]summary.json'"],
  ['grok_query_unicode_rows_version', "rows.path GLOB '*[/\\]summary.json'"],
  ['pi_title_rows_version', `instr(rows.session, '"agent":"pi"') > 0`],
  ['codebuddy_title_rows_version', "rows.path GLOB '*[/\\].codebuddy[/\\]projects[/\\]*'"],
  [
    'claude_harness_title_rows_version',
    `instr(rows.session, '"agent":"claude"') > 0 AND instr(rows.session, '"title":"<') > 0`
  ],
  ['copilot_usage_rows_version', `instr(rows.session, '"agent":"copilot"') > 0`],
  [
    'opencode_json_parts_rows_version',
    `instr(rows.session, '"agent":"opencode"') > 0 AND rows.path GLOB '*.json'`
  ],
  ['copilot_synthetic_turn_rows_version', `instr(rows.session, '"agent":"copilot"') > 0`],
  [
    'cursor_metadata_title_rows_version',
    `instr(rows.session, '"agent":"cursor"') > 0 AND instr(rows.session, '"title":"<') > 0`
  ],
  ['orca_journal_context_clear_rows_version', "rows.path GLOB '*#orca-journal:*'"],
  ['orca_journal_task_folder_cwd_rows_version', "rows.path GLOB '*#orca-journal:*'"],
  [
    'opencode_cache_tokens_rows_version',
    `instr(rows.session, '"agent":"opencode"') > 0 OR instr(rows.session, '"agent":"opencode2"') > 0 OR instr(rows.session, '"agent":"zcode"') > 0`
  ],
  [
    'claude_response_usage_rows_version',
    `instr(rows.session, '"agent":"claude"') > 0 OR instr(rows.session, '"agent":"qoder"') > 0`
  ],
  [
    'tool_result_title_rows_version',
    `((instr(rows.session, '"agent":"claude"') > 0 OR instr(rows.session, '"agent":"qoder"') > 0) AND instr(rows.session, '"titleKind":"fallback"') > 0) OR instr(rows.session, '"agent":"droid"') > 0 OR instr(rows.session, '"agent":"jcode"') > 0`
  ],
  ['dsh_salvaged_prefix_rows_version', "rows.session = 'null' AND rows.path GLOB '*.jsonl.zstd'"],
  [
    // Mixed rollouts can have nonzero counts even when camelCase turns were skipped.
    'codex_camel_case_messages_rows_version',
    `instr(rows.session, '"agent":"codex"') > 0`
  ],
  [
    // Codex rows cached with request context; their resume points drop as orphans on open.
    'codex_request_context_rows_version',
    `instr(rows.session, '"agent":"codex"') > 0 AND (instr(rows.session, '"title":"#') > 0 OR instr(rows.session, '"title":"<') > 0 OR instr(rows.session, '"lastUserPrompt":"#') > 0 OR instr(rows.session, '"lastUserPrompt":"<') > 0 OR instr(rows.session, '"role":"user","text":"#') > 0 OR instr(rows.session, '"role":"user","text":"<') > 0)`
  ],
  [
    'codex_environment_context_rows_version',
    `instr(rows.session, '"agent":"codex"') > 0 AND instr(rows.session, '<environment_context> <cwd>') > 0`
  ],
  // Orca context turns also counted toward messageCount, which no cached field reveals.
  ['antigravity_orca_context_rows_version', `instr(rows.session, '"agent":"antigravity"') > 0`],
  // Copilot rows that counted subagent turns; their resume points drop as orphans on open.
  ['copilot_subagent_rows_version', `instr(rows.session, '"agent":"copilot"') > 0`],
  // Droid rows that counted user_only/llm_only messages; their resume points drop as orphans on open.
  ['droid_visibility_rows_version', `instr(rows.session, '"agent":"droid"') > 0`],
  [
    // Untitled Kiro CLI rows cached with the generated title before the first-Prompt fallback.
    'kiro_cli_prompt_title_rows_version',
    `instr(rows.session, '"agent":"kiro"') > 0 AND instr(rows.session, '"title":"Kiro ') > 0`
  ],
  // Jcode rows that counted injected <system-reminder> messages and their tokens.
  ['jcode_system_reminder_rows_version', `instr(rows.session, '"agent":"jcode"') > 0`],
  // Antigravity rows that previewed or counted a user turn the model invented after its reply; a
  // preview cut at 220 characters need not hold the whole marker.
  [
    'antigravity_invented_user_turn_rows_version',
    `instr(rows.session, '"agent":"antigravity"') > 0`
  ],
  // Antigravity subagent transcripts previously cached as untitled top-level sessions.
  [
    'antigravity_subagent_rows_version',
    `instr(rows.session, '"agent":"antigravity"') > 0 AND instr(rows.session, '"title":"Antigravity ') > 0`
  ],
  // OpenCode rows whose previews held text OpenCode adds for the model only.
  ['opencode_synthetic_text_rows_version', `instr(rows.session, '"agent":"opencode"') > 0`],
  // Handed-off sessions titled with the opening of Orca's hand-off prompt.
  [
    'handed_off_title_rows_version',
    `instr(rows.session, '"title":"Continue work from the prior Orca session') > 0`
  ],
  [
    'next_message_title_rows_version',
    `instr(rows.session, '"title":"The saved chat history below provides context') > 0`
  ],
  // Claude editor context and Codex `!` commands cached as titles or previews.
  [
    'injected_block_title_rows_version',
    `(instr(rows.session, '"agent":"claude"') > 0 AND (instr(rows.session, '"<ide_') > 0 OR instr(rows.session, '"<terminal name=') > 0 OR instr(rows.session, '"<browser') > 0)) OR (instr(rows.session, '"agent":"codex"') > 0 AND instr(rows.session, '"<user_shell_command>') > 0)`
  ],
  // Orca worker sessions cached before non-Claude/Codex task titles and OpenCode/Hermes origin detection.
  [
    'orca_worker_origin_and_title_rows_version',
    `instr(rows.session, '"agent":"opencode"') > 0 OR instr(rows.session, '"agent":"opencode2"') > 0 OR instr(rows.session, '"agent":"zcode"') > 0 OR instr(rows.session, '"agent":"hermes"') > 0 OR instr(rows.session, '"title":"You are working inside Orca,') > 0 OR instr(rows.session, '"title":"You are a worker started by Orca,') > 0 OR instr(rows.session, '"title":"Please carry out this task from my Orca coordinator') > 0`
  ],
  // Bot chats titled with the recent-chats list or worker warning Orca puts before the request.
  [
    'recent_chats_title_rows_version',
    `instr(rows.session, '"title":"[Orca: your other chats active') > 0 OR instr(rows.session, '"title":"[Orca: Worker status') > 0`
  ],
  // Bot chats titled with the live-work list Orca sends alone when no other chat is recent.
  ['live_work_title_rows_version', `instr(rows.session, '"title":"[Orca: your live work now') > 0`],
  // Bot chats titled with a cut live-work list or no-live-work note.
  [
    'clipped_live_work_title_rows_version',
    `instr(rows.session, '"title":"[Orca: your live') > 0 OR instr(rows.session, '"title":"[Orca: you have') > 0 OR instr(rows.session, '"title":"[Orca: Worker status is unavailable. Earlier workers may still be running.]') > 0`
  ],
  // Bot chats and group turns whose prompts and previews open with what Orca sends before a message.
  [
    'other_chats_context_rows_version',
    `instr(rows.session, '[Orca: your other chats active') > 0 OR instr(rows.session, '[Orca: your live work now') > 0 OR instr(rows.session, '[Orca: you have no live work now') > 0 OR instr(rows.session, '[Orca: Worker status is unavailable') > 0 OR instr(rows.session, 'You are responding in the shared group') > 0 OR instr(rows.session, 'You are answering in the shared group') > 0`
  ],
  // Claude and Qoder rows that previewed injected turns as the user's.
  [
    'claude_harness_preview_rows_version',
    `(instr(rows.session, '"agent":"claude"') > 0 OR instr(rows.session, '"agent":"qoder"') > 0) AND (instr(rows.session, '"role":"user","text":"<') > 0 OR instr(rows.session, '"role":"user","text":"[') > 0 OR instr(rows.session, '"role":"user","text":"Base directory for this skill') > 0 OR instr(rows.session, '"role":"user","text":"This session is being continued') > 0 OR instr(rows.session, '"role":"user","text":"Caveat: ') > 0 OR instr(rows.session, '"role":"user","text":"Another Claude session sent') > 0 OR instr(rows.session, '"role":"user","text":"A message arrived from ') > 0)`
  ],
  // OpenCode 2 previews that lost turns behind tool-only steps; all of them were marked truncated.
  [
    'opencode2_tool_step_preview_rows_version',
    `instr(rows.session, '"agent":"opencode2"') > 0 AND instr(rows.session, '"previewMessagesTruncated":true') > 0`
  ],
  // CodeBuddy rows that counted system separators as messages.
  ['codebuddy_message_role_rows_version', `instr(rows.session, '"agent":"codebuddy"') > 0`],
  // Kimi rows that joined an interrupted reply to the next one or counted blank replies.
  ['kimi_interrupted_reply_rows_version', `instr(rows.session, '"agent":"kimi"') > 0`],
  // Hermes rows that previewed a correction's wrapper or folded the correction into its prompt.
  ['hermes_steer_rows_version', `instr(rows.session, '"agent":"hermes"') > 0`],
  // Image turns cached with Hermes' model notes in the user's prompt.
  ['hermes_image_prompt_rows_version', `instr(rows.session, '"agent":"hermes"') > 0`],
  // Old Hermes previews and titles can contain the expanded manual of a slash skill.
  [
    'hermes_skill_prompt_rows_version',
    `instr(rows.session, '"agent":"hermes"') > 0 AND instr(rows.session, '[IMPORTANT: The user has invoked the ') > 0`
  ],
  // Claude sessions titled with a teammate's status JSON.
  [
    'claude_teammate_status_title_rows_version',
    `instr(rows.session, '"agent":"claude"') > 0 AND instr(rows.session, '"title":"{') > 0`
  ]
]

export const SESSION_PARSE_CACHE_REPAIR_SQL = ROWS_REPAIR_ENTRIES.map(([key, filter]) =>
  rowsRepairSql(key, filter)
).join('')
