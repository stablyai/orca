import { useEffect, type MutableRefObject } from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { onEditorFileChosen } from '@/store/slices/editor/opening/editor-file-chosen'
import { takeRecentFilePickWake } from '@/lib/workspace/activation/workspace-switch-user-act'
import type { FileContent, ReloadContentOptions } from './editor-panel-content-types'
import { hasLiveRead } from './live-content-read'

/** Choosing a file that shows no content and has no read running reads it again. */
export function useReadOfChosenFile({
  activeContentFileIdRef,
  fileContentsRef,
  fileReadGenerationRef,
  isVisibleRef,
  openFilesRef,
  outstandingFileReadsRef,
  reloadContent
}: {
  activeContentFileIdRef: MutableRefObject<string | null>
  fileContentsRef: MutableRefObject<Record<string, FileContent>>
  fileReadGenerationRef: MutableRefObject<Record<string, number>>
  isVisibleRef: MutableRefObject<boolean>
  openFilesRef: MutableRefObject<OpenFile[]>
  outstandingFileReadsRef: MutableRefObject<Record<string, number>>
  reloadContent: (file: OpenFile, options?: ReloadContentOptions) => void
}): void {
  useEffect(
    () =>
      onEditorFileChosen((fileId) => {
        const file = openFilesRef.current.find((candidate) => candidate.id === fileId)
        const content = fileContentsRef.current[fileId]
        // A file about to become active is read when it is shown, unless an error is cached.
        const unread = content
          ? content.loadError !== undefined
          : activeContentFileIdRef.current === fileId
        if (
          !file ||
          !unread ||
          !isVisibleRef.current ||
          (file.mode !== 'edit' && file.mode !== 'markdown-preview') ||
          file.conflict?.kind === 'conflict-placeholder' ||
          hasLiveRead(fileReadGenerationRef.current, outstandingFileReadsRef.current, fileId)
        ) {
          return
        }
        reloadContent(file, {
          wakeWslDistro: takeRecentFilePickWake(file.id, file.worktreeId)
        })
      }),
    [
      activeContentFileIdRef,
      fileContentsRef,
      fileReadGenerationRef,
      isVisibleRef,
      openFilesRef,
      outstandingFileReadsRef,
      reloadContent
    ]
  )
}
