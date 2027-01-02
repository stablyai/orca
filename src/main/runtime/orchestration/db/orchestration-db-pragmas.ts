// Shared by main's connection and the schema preparation worker.
// busy_timeout first, so opening beside another connection's checkpoint waits rather than failing.
// auto_vacuum before WAL and any table so a new file returns free pages in bounded steps.
// Truncate WAL back to 8 MiB after checkpoint; temp_store=MEMORY avoids temp-dir failures (#38123).
// Keep hot B-tree pages resident (32 MiB); avoid mmap_size which conflicts with Windows quit-time
// file truncation (ERROR_USER_MAPPED_FILE) and POSIX external-connection truncation (SIGBUS).
export const ORCHESTRATION_DB_SESSION_PRAGMAS_SQL = `
  PRAGMA busy_timeout = 5000;
  PRAGMA auto_vacuum = INCREMENTAL;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA journal_size_limit = 8388608;
  PRAGMA temp_store = MEMORY;
  PRAGMA cache_size = -32768;
`

// Runs after schema work in the worker so main's connect sees the same settled schema version.
export const ORCHESTRATION_DB_OPTIMIZE_PRAGMAS_SQL = `
  PRAGMA analysis_limit = 400;
  PRAGMA optimize = 0x10002;
`
