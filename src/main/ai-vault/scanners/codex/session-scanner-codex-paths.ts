import { basename, dirname, join, resolve } from 'node:path'

export function codexArchivedSessionsDirFor(sessionsDir: string): string | null {
  return basename(sessionsDir) === 'sessions'
    ? join(dirname(sessionsDir), 'archived_sessions')
    : null
}

export function isArchivedCodexRolloutPath(filePath: string): boolean {
  const segments = filePath.split(/[\\/]/).filter(Boolean)
  for (let index = segments.length - 2; index >= 0; index--) {
    const segment = segments[index]
    if (segment === 'sessions') {
      return false
    }
    if (segment === 'archived_sessions') {
      return true
    }
  }
  return false
}

/** Prefer the real host home, then managed homes, so resume uses the canonical authentication lane. */
export function codexSessionRootRank(codexHome: string | null): number {
  if (codexHome === null) {
    return 0
  }
  const segments = codexHome.split(/[\\/]/).filter(Boolean)
  const isSharedRuntimeHome = segments.at(-2) === 'codex-runtime-home' && segments.at(-1) === 'home'
  const isPerAccountManagedHome = segments.at(-3) === 'codex-accounts' && segments.at(-1) === 'home'
  return isSharedRuntimeHome || isPerAccountManagedHome ? 1 : 2
}

/**
 * Compare rollout alias priority: live `sessions/` before `archived_sessions/`,
 * then preferred Codex home rank, then uncompressed `.jsonl` before `.jsonl.zst`.
 */
export function compareCodexRolloutAliasPriority(
  filePath: string,
  codexHome: string | null,
  bestPath: string,
  bestCodexHome: string | null
): number {
  const archiveDiff =
    Number(isArchivedCodexRolloutPath(filePath)) - Number(isArchivedCodexRolloutPath(bestPath))
  if (archiveDiff !== 0) {
    return archiveDiff
  }
  const rankDiff = codexSessionRootRank(codexHome) - codexSessionRootRank(bestCodexHome)
  if (rankDiff !== 0) {
    return rankDiff
  }
  return Number(filePath.endsWith('.zst')) - Number(bestPath.endsWith('.zst'))
}

export function codexHomeForSessionsDir(
  sessionsDir: string,
  defaultCodexHomeDir: string
): string | null {
  const codexHome = dirname(sessionsDir)
  return codexHome === defaultCodexHomeDir ? null : codexHome
}

export function uniqueCodexSessionsDirs(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const path of paths) {
    const trimmed = path.trim()
    if (!trimmed) {
      continue
    }
    const key = resolve(trimmed)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    unique.push(trimmed)
  }
  return unique
}
