import { resolve } from 'node:path'
import { ORCAD_LOCAL_SERVE_SELECTION_ENTRY } from '../../src/shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names'

/** Main-build Rollup inputs: output file name (without .js) to its source entry. */
export const MAIN_BUILD_ENTRY_POINTS: Record<string, string> = {
  index: resolve('src/main/index.ts'),
  'runtime-environment-store-worker-entry': resolve(
    'src/shared/remote-runtime/host-store/runtime-environment-store-worker-entry.ts'
  ),
  'backend-entry': resolve('src/main/backend/backend-entry.ts'),
  'browser-extension-native-host-supervisor-entry': resolve(
    'src/main/browser/extensions/native-messaging/browser-extension-native-host-supervisor-entry.ts'
  ),
  'daemon-entry': resolve('src/main/daemon/daemon-entry.ts'),
  'daemon-relay-entry': resolve('src/main/daemon/daemon-relay-entry.ts'),
  'plugin-host-entry': resolve('src/main/plugins/workers/plugin-host-entry.ts'),
  'plugin-source-transpile-worker-entry': resolve(
    'src/main/plugins/panels/plugin-source-transpile-worker-entry.ts'
  ),
  'computer-sidecar': resolve('src/main/computer/computer-sidecar.ts'),
  'claude-conversation-fork-worker-entry': resolve(
    'src/main/claude/transcripts/claude-conversation-fork-worker-entry.ts'
  ),
  'claude-external-policy-worker-entry': resolve(
    'src/main/claude/structured/launch/claude-external-policy-worker-entry.ts'
  ),
  'stt-worker': resolve('src/main/speech/stt-worker.ts'),
  'warp-theme-parser-worker': resolve('src/main/warp-themes/warp-theme-parser-worker.ts'),
  'session-search-worker-entry': resolve(
    'src/main/ai-vault-search/worker/session-search-worker-entry.ts'
  ),
  'foreign-sqlite-reader-entry': resolve(
    'src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts'
  ),
  'journal-sql-reader-entry': resolve(
    'src/main/native-chat/agent-session-journal/journal-sql-reader-entry.ts'
  ),
  // Chat reader threads run here so their heaps stay out of main's V8 cage.
  'utility-worker-host-entry': resolve('src/main/utility-worker-host/utility-worker-host-entry.ts'),
  'journal-sql-worker-entry': resolve(
    'src/main/native-chat/agent-session-journal/journal-sql-worker-entry.ts'
  ),
  'agent-identity-worker-entry': resolve(
    'src/main/agent-hooks/identity/agent-identity-worker-entry.ts'
  ),
  'imessage-worker-entry': resolve('src/main/imessage/imessage-worker-entry.ts'),
  'bots-db-worker-entry': resolve('src/main/bots/db-worker/bots-db-worker-entry.ts'),
  'orchestration-reader-entry': resolve(
    'src/main/runtime/orchestration/db/reader-worker/orchestration-reader-entry.ts'
  ),
  'session-scanner-service-entry': resolve(
    'src/main/ai-vault/scan-service/session-scanner-service-entry.ts'
  ),
  'wsl-transcript-fs-process-entry': resolve(
    'src/main/native-chat/transcript-filesystem/process/wsl-transcript-fs-process-entry.ts'
  ),
  'page-metadata-worker-entry': resolve(
    'src/main/network/page-metadata/page-metadata-worker-entry.ts'
  ),
  // libuv spawns inline; run port probes on a worker to keep the UI loop free.
  'port-scan-command-worker-entry': resolve('src/main/ports/port-scan-command-worker-entry.ts'),
  'command-path-directory-worker-entry': resolve(
    'src/main/command-path/command-path-directory-worker-entry.ts'
  ),
  // Focus-triggered usage probes must not block UI on cold CreateProcessW (#27362).
  'worker-thread-child-process-entry': resolve(
    'src/main/worker-thread-child-process/worker-thread-child-process-entry.ts'
  ),
  // Usage scans synchronously walk histories/SQLite; keep them off the main loop.
  'usage-scan-worker-entry': resolve('src/main/usage/scan-worker/usage-scan-worker-entry.ts'),
  'codex-history-disk-usage-worker-entry': resolve(
    'src/main/codex/history/disk-usage/codex-history-disk-usage-worker-entry.ts'
  ),
  // Opening the GitHub cache and committing its rows can stall for seconds on a loaded disk.
  'github-cache-writer-worker-entry': resolve(
    'src/main/persistence/loading-store/github-cache/github-cache-writer-worker-entry.ts'
  ),
  'codex-account-copies-worker-entry': resolve(
    'src/main/codex/history/shared-store/codex-account-copies-worker-entry.ts'
  ),
  'codex-rollout-history-references-worker-entry': resolve(
    'src/main/codex/history/cleanup/codex-rollout-history-references-worker-entry.ts'
  ),
  // Launch trust grants edit large Codex configs and the ownership ledger; keep them off main.
  'codex-project-trust-worker-entry': resolve(
    'src/main/codex/trust/project-trust/codex-project-trust-worker-entry.ts'
  ),
  'workspace-space-scan-worker-entry': resolve(
    'src/main/workspaces/space-analysis/workspace-space-scan-worker-entry.ts'
  ),
  'worktree-catalog-worker-entry': resolve(
    'src/main/workspaces/catalog/worker/worktree-catalog-worker-entry.ts'
  ),
  // A long PDF's text extraction would freeze the window on the main thread.
  'google-pdf-text-worker-entry': resolve('src/main/google/pdf/google-pdf-text-worker-entry.ts'),
  'browser-extension-manifest-worker-entry': resolve(
    'src/main/browser/extensions/installation/browser-extension-manifest-worker-entry.ts'
  ),
  // Tiled screenshot decoding, stitching, and PNG encoding would otherwise stall main.
  'cdp-screenshot-stitch-worker-entry': resolve(
    'src/main/browser/cdp/commands/cdp-screenshot-stitch-worker-entry.ts'
  ),
  // Copies and reads another browser's cookie store to list its sites.
  'browser-cookie-source-sites-worker-entry': resolve(
    'src/main/browser/cookies/sources/source-sites/browser-cookie-source-sites-worker-entry.ts'
  ),
  'speech-migration-worker-entry': resolve('src/main/speech/speech-migration-worker-entry.ts'),
  // Why: a first account setup can merge a large history tree with sync fs calls.
  'claude-profile-setup-worker-entry': resolve(
    'src/main/claude-accounts/profiles/setup/claude-profile-setup-worker-entry.ts'
  ),
  'profile-state-backup-worker-entry': resolve(
    'src/main/persistence/profile-state/backup/profile-state-backup-worker-entry.ts'
  ),
  'profile-state-writer-worker-entry': resolve(
    'src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts'
  ),
  // Isolate native @parcel/watcher faults from main (#7547).
  'parcel-watcher-process-entry': resolve(
    'src/main/filesystem/watcher-process/parcel-watcher-process-entry.ts'
  ),
  'worktree-stat-worker-entry': resolve(
    'src/main/workspaces/watchers/stat-worker/worktree-stat-worker-entry.ts'
  ),
  // Why: `orca serve` runs it under ELECTRON_RUN_AS_NODE so the CLI never bundles orcad prep.
  [ORCAD_LOCAL_SERVE_SELECTION_ENTRY]: resolve(
    'src/main/orcad/orcad-local-serve-selection-entry.ts'
  ),
  // Worker survives macOS 26 AppKit main-thread deadlock without another Electron process.
  'main-thread-hang-watchdog-entry': resolve(
    'src/main/hang-watchdog/main-thread-hang-watchdog-entry.ts'
  ),
  ...Object.fromEntries(
    CLI_MAIN_ENTRY_NAMES.map((module) => [module, resolve(`src/main/${module}.ts`)])
  )
}
