import { join } from 'node:path'
import {
  isWindowsAbsolutePathLike,
  relativePathInsideRoot
} from '#shared/file-access/cross-platform-path'

// Only the dated live tree and the flat archive beside it may establish credential provenance.
const ROLLOUT_RELATIVE_PATH = /^\d{4}\/\d{2}\/\d{2}\/rollout-[^/:]+\.jsonl(?:\.zst)?$/
const ARCHIVED_ROLLOUT_NAME = /^rollout-[^/\\:]+\.jsonl(?:\.zst)?$/
const ROLLOUT_LAYOUTS = [
  { folder: 'sessions', layout: ROLLOUT_RELATIVE_PATH },
  { folder: 'archived_sessions', layout: ARCHIVED_ROLLOUT_NAME }
] as const
// Match the case folding used for trusted Windows homes.
const CODEX_ROLLOUT_LAYOUT_PATH =
  /(?:^|\/)(?:sessions\/\d{4}\/\d{2}\/\d{2}|archived_sessions)\/rollout-[^/]+\.jsonl(?:\.zst)?$/i

/** Whether a rollout sits in a Codex home's flat archive; a live copy anywhere outranks it. */
export function isArchivedCodexRolloutPath(filePath: string): boolean {
  return filePath.split(/[\\/]/).at(-2) === 'archived_sessions'
}

const DATED_ROLLOUT_PATH =
  /^(.*[\\/])sessions([\\/])\d{4}[\\/]\d{2}[\\/]\d{2}[\\/](rollout-[^\\/]+\.jsonl(?:\.zst)?)$/
const ARCHIVED_ROLLOUT_PATH =
  /^(.*[\\/])archived_sessions([\\/])(rollout-(\d{4})-(\d{2})-(\d{2})T[^\\/]+)$/

/** Where Codex moves this live rollout when its thread is archived; null for any other path. */
export function archivedCodexRolloutPath(livePath: string): string | null {
  const [, home, separator, name] = DATED_ROLLOUT_PATH.exec(livePath) ?? []
  return name ? `${home}archived_sessions${separator}${name}` : null
}

/** Where an archived rollout lives once restored; any other path is returned as it is. */
export function liveCodexRolloutPath(filePath: string): string {
  return filePath.replace(ARCHIVED_ROLLOUT_PATH, '$1sessions$2$4$2$5$2$6$2$3')
}

/** Whether a path relative to a Codex archive names a rollout; Codex keeps that folder flat. */
export function isArchivedCodexRolloutName(relativePath: string): boolean {
  return ARCHIVED_ROLLOUT_NAME.test(relativePath)
}

// Only fold extended drive paths; reject device namespaces and extended UNC paths.
export function toCodexTrustedPathComparisonCopy(filePath: string): string | null {
  if (filePath.startsWith('\\\\.\\')) {
    return null
  }
  return filePath.startsWith('\\\\?\\')
    ? (filePath.match(/^\\\\\?\\([A-Za-z]:[\\/][\s\S]*)$/)?.[1] ?? null)
    : filePath
}

/** Returns the `YYYY/MM/DD/rollout-*.jsonl` tail, or null outside the dated layout. */
export function codexDatedRolloutRelativePath(
  sessionsRoot: string,
  filePath: string
): string | null {
  return rolloutTail(sessionsRoot, filePath, ROLLOUT_RELATIVE_PATH)
}

/** A live or archived rollout's path relative to its Codex home, or null outside both layouts. */
export function codexHomeRolloutRelativePath(codexHome: string, filePath: string): string | null {
  for (const { folder, layout } of ROLLOUT_LAYOUTS) {
    const tail = rolloutTail(join(codexHome, folder), filePath, layout)
    if (tail) {
      return `${folder}/${tail}`
    }
  }
  return null
}

/** Every home's live tree before any archive, which only holds chats with no live copy. */
export function rolloutRoots(homes: readonly string[]) {
  return ROLLOUT_LAYOUTS.flatMap(({ folder, layout }) =>
    homes.map((homePath) => ({ homePath, sessionsRoot: join(homePath, folder), layout }))
  )
}

export function rolloutTail(sessionsRoot: string, filePath: string, layout: RegExp): string | null {
  const comparisonSessionsRoot = toCodexTrustedPathComparisonCopy(sessionsRoot)
  const comparisonFilePath = toCodexTrustedPathComparisonCopy(filePath)
  if (!comparisonSessionsRoot || !comparisonFilePath) {
    return null
  }
  // Windows-syntax suffixes come back with `/` separators; POSIX keeps `\` as a name byte.
  const relativePath = relativePathInsideRoot(comparisonSessionsRoot, comparisonFilePath)
  return relativePath && layout.test(relativePath) ? relativePath : null
}

/** Recognize rejected Codex provenance even under a removed or untrusted home. */
export function claimsCodexRolloutLayout(transcriptPath: string | undefined): boolean {
  const persistedPath = transcriptPath?.trim()
  if (!persistedPath) {
    return false
  }
  return CODEX_ROLLOUT_LAYOUT_PATH.test(
    isWindowsAbsolutePathLike(persistedPath) ? persistedPath.replace(/\\/g, '/') : persistedPath
  )
}
