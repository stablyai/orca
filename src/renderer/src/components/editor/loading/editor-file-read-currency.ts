import {
  isSameEditorFileOperationIdentity,
  type acquireEditorFileOperation
} from '@/lib/editor/file-operations/editor-file-operation-owner'
import { resolveWorkspaceDirectory } from '@/lib/workspace/paths/workspace-directory'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

export type EditorFileRead = {
  id: string
  isLatest: () => boolean
  matchesRequest: (file: OpenFile) => boolean
  requestedFile: OpenFile | undefined
  requiredLive: boolean
  acquisition: ReturnType<typeof acquireEditorFileOperation> | null
}

const liveTabOf = (read: EditorFileRead): OpenFile | undefined =>
  useAppStore.getState().openFiles.find((file) => file.id === read.id)

export function isEditorFileReadCurrent(read: EditorFileRead): boolean {
  if (!read.isLatest()) {
    return false
  }
  const live = liveTabOf(read)
  if ((live && !read.matchesRequest(live)) || (read.requiredLive && !live)) {
    return false
  }
  if (read.requestedFile && live && !isSameEditorFileOperationIdentity(read.requestedFile, live)) {
    return false
  }
  try {
    read.acquisition?.assertCurrent()
    return true
  } catch {
    return false
  }
}

/** Listing a moved project at its new folder makes a read started before it stale, and nothing else reloads the tab. */
export function wasOwnerListedDuringRead(read: EditorFileRead): boolean {
  const live = liveTabOf(read)
  return (
    read.isLatest() &&
    live !== undefined &&
    read.matchesRequest(live) &&
    read.acquisition?.context.worktreePath === null &&
    resolveWorkspaceDirectory(
      useAppStore.getState(),
      live.worktreeId,
      read.acquisition.provenance.generation.route.executionHostId
    ) !== null
  )
}
