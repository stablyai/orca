import { basename, join } from 'node:path'
import { relativePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import { codexDatedRolloutRelativePath } from '../resume/codex-session-resume-home'

export type RolloutName = { path: string; root: string; home: string; isLegacyCopy?: boolean }

export const CODEX_ARCHIVED_DATED_ROLLOUT_NAME =
  /^rollout-(\d{4})-(\d{2})-(\d{2})T[^/\\:]+\.jsonl(?:\.zst)?$/

const ROLLOUT_THREAD_ID =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl(?:\.zst)?$/i

function toTrustedPathComparisonCopy(filePath: string): string | null {
  if (filePath.startsWith('\\\\.\\')) {
    return null
  }
  return filePath.startsWith('\\\\?\\')
    ? (filePath.match(/^\\\\\?\\([A-Za-z]:[\\/][\s\S]*)$/)?.[1] ?? null)
    : filePath
}

/** Returns `YYYY/MM/DD/rollout-*.jsonl` for a direct rollout child of `archived_sessions/`. */
export function codexArchivedRolloutDatedStem(
  archivedRoot: string,
  filePath: string
): string | null {
  const rootCopy = toTrustedPathComparisonCopy(archivedRoot)
  const pathCopy = toTrustedPathComparisonCopy(filePath)
  const rel = rootCopy && pathCopy ? relativePathInsideRoot(rootCopy, pathCopy) : null
  const match = rel ? CODEX_ARCHIVED_DATED_ROLLOUT_NAME.exec(rel) : null
  return match && rel ? `${match[1]}/${match[2]}/${match[3]}/${rel.replace(/\.zst$/, '')}` : null
}

/** Extracts the Codex thread UUID from a rollout filename or path (ignoring revert suffix). */
export function codexRolloutThreadId(nameOrPath: string): string | null {
  return basename(nameOrPath).match(ROLLOUT_THREAD_ID)?.[1]?.toLowerCase() ?? null
}

/** The `YYYY/MM/DD/rollout-*.jsonl` stem in one of these homes' `sessions/`; `.zst` maps to its `.jsonl`. */
export function rolloutStem(homes: readonly string[], filePath: string): string | null {
  for (const home of homes) {
    const relativePath = codexDatedRolloutRelativePath(join(home, 'sessions'), filePath)
    if (relativePath) {
      return relativePath.replace(/\.zst$/, '')
    }
  }
  return null
}

/** Resolves a `YYYY/MM/DD/rollout-*.jsonl` stem from either `sessions/` or `archived_sessions/`. */
export function resolveRolloutStem(homes: readonly string[], filePath: string): string | null {
  const dated = rolloutStem(homes, filePath)
  if (dated) {
    return dated
  }
  for (const home of homes) {
    const archived = codexArchivedRolloutDatedStem(join(home, 'archived_sessions'), filePath)
    if (archived) {
      return archived
    }
  }
  return null
}

/** Codex compresses idle rollouts and history passes link them across homes, so match by name. */
export function rolloutNames(homes: readonly string[], stem: string): RolloutName[] {
  const parts = stem.split('/')
  const fileName = basename(stem)
  return homes.flatMap((home) => {
    const sessions = join(home, 'sessions')
    const archived = join(home, 'archived_sessions')
    return [
      { path: join(sessions, ...parts), root: sessions, home },
      { path: `${join(sessions, ...parts)}.zst`, root: sessions, home },
      { path: join(archived, fileName), root: archived, home },
      { path: `${join(archived, fileName)}.zst`, root: archived, home }
    ]
  })
}
