import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import { joinPath } from '@/lib/path'

export function innerReposHoldingChanges(
  changes: readonly FsChangedPayload[],
  worktreePath: string,
  innerRepos: Iterable<string>
): string[] {
  const events = changes.flatMap((change) => change.events)
  if (events.some((event) => event.kind === 'overflow')) {
    return [...innerRepos]
  }
  const paths = events
    .flatMap(({ absolutePath, oldAbsolutePath = absolutePath }) => [absolutePath, oldAbsolutePath])
    .map(normalizeRuntimePathForComparison)
  return [...innerRepos].filter((path) =>
    paths.some(createNormalizedPathInsideOrEqualMatcher(joinPath(worktreePath, path)))
  )
}
