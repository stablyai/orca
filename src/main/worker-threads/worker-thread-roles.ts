/** Thread names: crash reports and native samples show these instead of "WorkerThread". */
export type WorkerThreadRole =
  | 'orca-agent-identity'
  | 'orca-imessage'
  | 'orca-bots-db'
  | 'orca-browser-extension-manifest'
  | 'orca-child-process-spawner'
  | 'orca-claude-profile-setup'
  | 'orca-claude-rewind-transcript'
  | 'orca-codex-account-copies'
  | 'orca-codex-history-disk-usage'
  | 'orca-codex-project-trust'
  | 'orca-codex-rollout-references'
  | 'orca-command-path-directory'
  | 'orca-environment-store'
  | 'orca-foreign-sqlite-reader'
  | 'orca-github-cache-writer'
  | 'orca-google-pdf-text'
  | 'orca-cookie-source-sites'
  | 'orca-hang-pressure'
  | 'orca-journal-checkpoint'
  | 'orca-journal-sql-reader'
  | 'orca-journal-sql-writer'
  | 'orca-main-thread-hang-watchdog'
  | 'orca-markdown-account-home'
  | 'orca-missing-path-look'
  | 'orca-opencode-sqlite-reader'
  | 'orca-orchestration-checkpoint'
  | 'orca-orchestration-reader'
  | 'orca-orchestration-schema-prep'
  | 'orca-plugin-transpile'
  | 'orca-plugin-worker-parent-watchdog'
  | 'orca-page-metadata'
  | 'orca-port-scan'
  | 'orca-profile-state-backup'
  | 'orca-profile-state-writer'
  | 'orca-row-cache-checkpoint'
  | 'orca-screenshot-stitch'
  | 'orca-session-search'
  | 'orca-speech-migration'
  | 'orca-usage-scan'
  | 'orca-warp-theme-parser'
  | 'orca-workspace-space-scan'
  | 'orca-worktree-catalog'
  | 'orcad-event-loop-watchdog'

// Linux comm cuts both journal SQL roles to "orca-journal-sq" after 15 bytes.
export function workerThreadName(role: WorkerThreadRole): string {
  if (process.platform === 'linux') {
    if (role === 'orca-journal-sql-reader') {
      return 'orca-journal-rd'
    }
    if (role === 'orca-journal-sql-writer') {
      return 'orca-journal-wr'
    }
  }
  return role
}
