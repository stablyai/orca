/** Config folders the user chose per Claude account; kept apart from account records like display names. */
export type ClaudeConfigDirs = {
  /** System default launches run with this as CLAUDE_CONFIG_DIR, login included. */
  systemDefault?: string
  /** Managed accounts share skills, agents, hooks, plugins, CLAUDE.md and settings from these. */
  accounts?: Record<string, string>
}

export type ClaudeConfigFolderProblem = 'missing' | 'not-folder' | 'unreadable'

export type ClaudeConfigDirSettings = {
  /** Absent keeps CLAUDE_CONFIG_DIR or ~/.claude for every account. */
  claudeConfigDirs?: ClaudeConfigDirs
}

/** null addresses System default. */
export function getClaudeConfigDir(
  dirs: ClaudeConfigDirs | null | undefined,
  accountId: string | null
): string | undefined {
  const dir = accountId === null ? dirs?.systemDefault : dirs?.accounts?.[accountId]
  return typeof dir === 'string' && dir.trim() ? dir.trim() : undefined
}

/** The next map, or null when nothing changes; a null dir restores the default. */
export function withClaudeConfigDir(
  dirs: ClaudeConfigDirs | null | undefined,
  accountId: string | null,
  dir: string | null
): ClaudeConfigDirs | null {
  if ((getClaudeConfigDir(dirs, accountId) ?? null) === dir) {
    return null
  }
  const next: ClaudeConfigDirs = { ...dirs, accounts: { ...dirs?.accounts } }
  if (accountId === null) {
    if (dir === null) {
      delete next.systemDefault
    } else {
      next.systemDefault = dir
    }
  } else if (dir === null) {
    delete next.accounts![accountId]
  } else {
    next.accounts![accountId] = dir
  }
  return next
}
