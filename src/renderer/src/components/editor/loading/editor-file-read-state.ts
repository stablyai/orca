import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  isSameEditorFileOperationIdentity,
  type acquireEditorFileOperation
} from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { EditorPanelContentLoadOptions } from '../external-changes/useEditorPanelExternalContentEvents'
import { WORKTREE_OWNER_UNREACHABLE_ERROR, type FileContent } from './editor-panel-content-types'

const MAX_READS_OVER_CHANGED_CONNECTION = 6

export const UNREACHABLE_HOST: FileContent = {
  content: '',
  isBinary: false,
  loadError: WORKTREE_OWNER_UNREACHABLE_ERROR
}

/** Options for reading again after `owner-changed`; null once too many reads in a row ended so. */
export function optionsAfterChangedConnection(
  options: EditorPanelContentLoadOptions | undefined
): EditorPanelContentLoadOptions | null {
  const changedReads = (options?.changedReads ?? 0) + 1
  // Not a user act any more, so it may not start a stopped distro.
  return changedReads < MAX_READS_OVER_CHANGED_CONNECTION
    ? { ...options, wakeWslDistro: false, changedReads }
    : null
}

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
  if (requested && live && requested.hostAuthorizedPath !== live.hostAuthorizedPath) {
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
