import { basename, dirname, join } from 'node:path'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { codexDatedRolloutRelativePath } from '../resume/codex-session-resume-home'

export type RolloutName = { path: string; root: string }

const ARCHIVED_ROLLOUT_DATE = /^rollout-(\d{4})-(\d{2})-(\d{2})T.*\.jsonl(?:\.zst)?$/i
const ROLLOUT_THREAD_ID =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl(?:\.zst)?$/i

/** The stable thread ID encoded in a rollout basename (before any `_<rolloutId>` revert suffix). */
export function codexRolloutThreadId(nameOrPath: string): string | null {
  return basename(nameOrPath).match(ROLLOUT_THREAD_ID)?.[1]?.toLowerCase() ?? null
}

/** The `YYYY/MM/DD/rollout-*.jsonl` stem in one of these homes; archived and `.zst` map to it. */
export function rolloutStem(homes: readonly string[], filePath: string): string | null {
  for (const home of homes) {
    const relativePath = codexDatedRolloutRelativePath(join(home, 'sessions'), filePath)
    if (relativePath) {
      return relativePath.replace(/\.zst$/, '')
    }
    const archivedRoot = join(home, 'archived_sessions')
    if (isPathInsideOrEqual(archivedRoot, dirname(filePath))) {
      const name = basename(filePath)
      const dateMatch = name.match(ARCHIVED_ROLLOUT_DATE)
      if (dateMatch) {
        const [, year, month, day] = dateMatch
        return `${year}/${month}/${day}/${name.replace(/\.zst$/, '')}`
      }
    }
  }
  return null
}

/** Codex compresses idle rollouts and history passes link them across homes, so match by name. */
export function rolloutNames(homes: readonly string[], stem: string): RolloutName[] {
  const parts = stem.split('/')
  const fileName = parts.at(-1) ?? stem
  return homes.flatMap((home) => {
    const sessions = join(home, 'sessions')
    const archived = join(home, 'archived_sessions')
    return [
      { path: join(sessions, ...parts), root: sessions },
      { path: `${join(sessions, ...parts)}.zst`, root: sessions },
      { path: join(archived, fileName), root: archived },
      { path: `${join(archived, fileName)}.zst`, root: archived }
    ]
  })
}
