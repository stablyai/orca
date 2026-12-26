import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  isSameEditorFileOperationIdentity,
  type acquireEditorFileOperation
} from '@/lib/editor/file-operations/editor-file-operation-owner'

/**
 * `owner-changed`: the tab still wants this file, but its host connected anew or its owner changed
 * during the read. The answer is not trusted, and nothing else starts another read.
 */
export type EditorFileReadState = 'current' | 'superseded' | 'owner-changed'

export function editorFileReadState(read: {
  isNewest: boolean
  live: OpenFile | undefined
  matchesRequest: (file: OpenFile) => boolean
  requested: OpenFile | undefined
  requiresLive: boolean
  acquisition: ReturnType<typeof acquireEditorFileOperation> | null
}): EditorFileReadState {
  const { live, requested, acquisition } = read
  if (!read.isNewest || (live && !read.matchesRequest(live)) || (read.requiresLive && !live)) {
    return 'superseded'
  }
  if (requested && live && !isSameEditorFileOperationIdentity(requested, live)) {
    return 'owner-changed'
  }
  try {
    acquisition?.assertCurrent()
    return 'current'
  } catch {
    return live ? 'owner-changed' : 'superseded'
  }
}
