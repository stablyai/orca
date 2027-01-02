import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import {
  buildFolderStatusMap,
  buildStatusMap,
  getPathDecoration,
  ignoringPathCase
} from '#shared/git/status/git-path-decoration'
import type {
  GitFileStatus,
  GitStatusEntry,
  GitStatusResult
} from '#shared/git/status/git-status-types'
import { joinPath } from '@/lib/path'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerRowProjection } from './file-explorer-row-projection'

const MAX_OPEN_INNER_REPOS = 10

/** One submodule's or inner repo's own changes, by paths inside it. */
type InnerRepoStatus = {
  entries: GitStatusEntry[]
  ignoreCase: boolean
  files: Map<string, GitFileStatus>
  folders: Map<string, GitFileStatus | null>
}

/** By the repo's folder as Files lists it. */
export type InnerRepoStatuses = ReadonlyMap<string, InnerRepoStatus>

export function createInnerRepoStatus({
  entries,
  ignoreCase = false
}: Pick<GitStatusResult, 'entries' | 'ignoreCase'>): InnerRepoStatus {
  return {
    entries,
    ignoreCase,
    files: buildStatusMap(entries, ignoreCase),
    folders: buildFolderStatusMap(entries, ignoreCase)
  }
}

/** The inner repos open in Files, each with what the workspace's own status says about it. */
export function openInnerRepos(
  entries: readonly GitStatusEntry[],
  ignoreCase: boolean,
  expanded: ReadonlySet<string>,
  rowProjection: Pick<FileExplorerRowProjection, 'getRowByPath'>,
  displayRoot?: string | null
): ReadonlyMap<string, string> {
  const reported = new Map<string, string>()
  for (const { area, path, status, submodule } of entries) {
    // Git lists an untracked repo as its folder, and every other untracked file by name.
    if (submodule || (area === 'untracked' && path.endsWith('/'))) {
      const folder = path.replace(/\/$/, '')
      const row = JSON.stringify([area, status, submodule])
      reported.set(folder, `${reported.get(folder) ?? ''}${row}`)
    }
  }
  ignoringPathCase(reported, ignoreCase)
  const open = new Map<string, string>()
  // The folder Files is scoped to, and those above it, have no row.
  const rootFolders = displayRoot?.split('/') ?? []
  for (let depth = 1; depth <= rootFolders.length; depth += 1) {
    const folder = rootFolders.slice(0, depth).join('/')
    const row = getPathDecoration(reported, folder)
    if (row) {
      open.set(folder, row)
    }
  }
  for (const directory of reported.size > 0 ? expanded : []) {
    // A closed folder above leaves it expanded but without a row.
    const relativePath = rowProjection.getRowByPath(directory)?.relativePath
    const row = relativePath ? getPathDecoration(reported, relativePath) : null
    if (relativePath && row) {
      open.set(relativePath, row)
      if (open.size === MAX_OPEN_INNER_REPOS) {
        break
      }
    }
  }
  return open
}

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

export function innerRepoNodeStatus(
  statuses: InnerRepoStatuses,
  { isDirectory, relativePath }: Pick<TreeNode, 'isDirectory' | 'relativePath'>
): GitFileStatus | null {
  for (const [path, { files, folders }] of statuses) {
    if (relativePath.startsWith(`${path}/`)) {
      return getPathDecoration(isDirectory ? folders : files, relativePath.slice(path.length + 1))
    }
  }
  return null
}
