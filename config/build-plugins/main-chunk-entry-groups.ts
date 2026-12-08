import { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names'

// Explicit non-CLI entries unpacked in config/electron-builder.config.cjs.
export const UNPACKED_MAIN_WORKER_ENTRY_NAMES = [
  'daemon-entry',
  'daemon-relay-entry',
  'session-scanner-service-entry',
  'wsl-transcript-fs-process-entry',
  'foreign-sqlite-reader-entry',
  'agent-identity-worker-entry',
  'bots-db-worker-entry',
  'orchestration-reader-entry',
  'session-search-worker-entry',
  'journal-sql-worker-entry',
  'journal-sql-reader-entry',
  'plugin-host-entry',
  'browser-extension-native-host-supervisor-entry',
  'computer-sidecar',
  'parcel-watcher-process-entry',
  'orcad/orcad-local-serve-selection-entry'
] as const

export const UNPACKED_MAIN_ENTRY_NAMES = [
  ...UNPACKED_MAIN_WORKER_ENTRY_NAMES,
  ...CLI_MAIN_ENTRY_NAMES
] as const

// Tiny pure-Node worker and hot CLI entries kept in a minimal core chunk so neither
// short-lived workers nor ordinary CLI connections load large CLI/daemon startup bundles.
export const LIGHTWEIGHT_CORE_ENTRY_NAMES = [
  'command-path-directory-worker-entry',
  'daemon/endpoint/publication/daemon-socket-endpoint-path',
  'backend/node-service-environment',
  'worker-threads/worker-send-ledger',
  'worker-threads/worker-thread-entry-path',
  'worker-threads/worker-thread-spawn',
  'utility-worker-host-entry'
] as const

export const LIGHTWEIGHT_WORKER_ENTRY_NAMES = [
  ...LIGHTWEIGHT_CORE_ENTRY_NAMES,
  'warp-theme-parser-worker',
  'port-scan-command-worker-entry',
  'workspace-space-scan-worker-entry',
  'worktree-stat-worker-entry',
  'worker-thread-child-process-entry'
] as const

// Isolate session-scanner and session-search workers from mega CLI/daemon/worker startup bundles
// so each V8 isolate loads only transcript/search code instead of ~4.5 MB of unrelated modules.
export const SESSION_SCANNER_WORKER_ENTRY_NAMES = [
  'session-scanner-service-entry',
  'session-search-worker-entry'
] as const

// Isolate Zod-free unpacked/packed workers from mega CLI/daemon/worker startup bundles
// so each V8 isolate stays small instead of loading ~4.5 MB of unrelated modules (~35 MB V8 heap).
export const ZOD_FREE_WORKER_ENTRY_NAMES = [
  'agent-identity-worker-entry',
  'orchestration-reader-entry',
  'main-thread-hang-watchdog-entry',
  'worktree-catalog-worker-entry',
  'profile-state-writer-worker-entry',
  'codex-project-trust-worker-entry'
] as const
