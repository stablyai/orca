import type { WorktreeMeta } from '#shared/worktree/meta-types'

// A WSL move blocks writes. Preserve the first timestamp only while its workspace is alive.
export const movingFolderSources = new WeakMap<
  WorktreeMeta,
  NonNullable<WorktreeMeta['folderRenameSource']>
>()
