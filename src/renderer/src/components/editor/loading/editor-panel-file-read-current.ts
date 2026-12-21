import type { MutableRefObject } from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store/index'
import { MARKDOWN_PREVIEW_PRELOAD } from './markdown-preview-preload'
import {
  isSameEditorFileOperationIdentity,
  type acquireEditorFileOperation
} from '@/lib/editor/file-operations/editor-file-operation-owner'

export function matchesEditorFileReadRequest(
  file: OpenFile,
  filePath: string,
  worktreeId: string | undefined,
  relativePath: string | undefined
): boolean {
  return (
    file.filePath === filePath &&
    (worktreeId === undefined || file.worktreeId === worktreeId) &&
    (relativePath === undefined || file.relativePath === relativePath)
  )
}

export function isEditorPanelFileReadCurrent({
  id,
  generation,
  fileReadGenerationRef,
  requestedFile,
  requiredLive,
  matchesRequest,
  acquisition
}: {
  id: string
  generation: number
  fileReadGenerationRef: MutableRefObject<Record<string, number>>
  requestedFile: OpenFile | undefined
  requiredLive: boolean
  matchesRequest: (file: OpenFile) => boolean
  acquisition: ReturnType<typeof acquireEditorFileOperation> | null
}): boolean {
  if (fileReadGenerationRef.current[id] !== generation) {
    return false
  }
  const live = useAppStore.getState().openFiles.find((file) => file.id === id)
  if ((live && !matchesRequest(live)) || (requiredLive && !live)) {
    return false
  }
  if (
    requestedFile &&
    live &&
    (requestedFile[MARKDOWN_PREVIEW_PRELOAD] !== live[MARKDOWN_PREVIEW_PRELOAD] ||
      !isSameEditorFileOperationIdentity(requestedFile, live))
  ) {
    return false
  }
  try {
    acquisition?.assertCurrent()
    return true
  } catch {
    return false
  }
}
