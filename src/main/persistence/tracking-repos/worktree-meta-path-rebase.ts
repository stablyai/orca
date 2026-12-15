import { rebasePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import {
  filesystemPathToFileUri,
  fileUriToFilesystemPath
} from '../../../shared/file-links/file-uri-path'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'

/** Rebases a `file://` URI inside `oldRoot` to `newRoot`, keeping trailing slash, query, and hash. */
export function rebaseFileUriInsideRoot(
  rawUrl: string,
  oldRoot: string,
  newRoot: string
): string | null {
  if (!rawUrl.toLowerCase().startsWith('file:')) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  const fsPath = fileUriToFilesystemPath(parsed)
  if (!fsPath) {
    return null
  }
  const rebased = rebasePathInsideRoot(fsPath, oldRoot, newRoot)
  if (!rebased || rebased === fsPath) {
    return null
  }
  let nextUri = filesystemPathToFileUri(rebased)
  if (parsed.pathname.endsWith('/') && !nextUri.endsWith('/')) {
    nextUri += '/'
  }
  return `${nextUri}${parsed.search}${parsed.hash}`
}

export function rebaseWorktreeMetaPaths(
  meta: WorktreeMeta,
  oldRoot: string,
  newRoot: string
): WorktreeMeta {
  let changed = false
  let taskFolderRoot = meta.taskFolderRoot
  if (taskFolderRoot) {
    const rebasedRoot = rebasePathInsideRoot(taskFolderRoot, oldRoot, newRoot)
    if (rebasedRoot && rebasedRoot !== taskFolderRoot) {
      taskFolderRoot = rebasedRoot
      changed = true
    }
  }
  let taskFolderMembers = meta.taskFolderMembers
  if (taskFolderMembers && taskFolderMembers.length > 0) {
    let membersChanged = false
    const nextMembers = taskFolderMembers.map((member) => {
      const nextSource =
        rebasePathInsideRoot(member.sourcePath, oldRoot, newRoot) ?? member.sourcePath
      const nextCheckout =
        rebasePathInsideRoot(member.checkoutPath, oldRoot, newRoot) ?? member.checkoutPath
      const nextGitdir = member.gitdirPath
        ? (rebasePathInsideRoot(member.gitdirPath, oldRoot, newRoot) ?? member.gitdirPath)
        : undefined
      if (
        nextSource !== member.sourcePath ||
        nextCheckout !== member.checkoutPath ||
        nextGitdir !== member.gitdirPath
      ) {
        membersChanged = true
        return {
          ...member,
          sourcePath: nextSource,
          checkoutPath: nextCheckout,
          ...(nextGitdir !== undefined ? { gitdirPath: nextGitdir } : {})
        }
      }
      return member
    })
    if (membersChanged) {
      taskFolderMembers = nextMembers
      changed = true
    }
  }
  if (!changed) {
    return meta
  }
  return {
    ...meta,
    ...(taskFolderRoot !== undefined ? { taskFolderRoot } : {}),
    ...(taskFolderMembers !== undefined ? { taskFolderMembers } : {})
  }
}
