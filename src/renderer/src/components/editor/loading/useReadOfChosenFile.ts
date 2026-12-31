import { useEffect, type MutableRefObject } from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { onEditorFileChosen } from '@/store/slices/editor/opening/editor-file-chosen'
import { takeRecentFilePickWake } from '@/lib/workspace/activation/workspace-switch-user-act'
import type { DiffContent, FileContent, ReloadContentOptions } from './editor-panel-content-types'
import { hasLiveRead } from './live-content-read'

/** Choosing a file that shows no content and has no read running reads it again. */
export function useReadOfChosenFile({
  activeContentFileIdRef,
  diffContentsRef,
  fileContentsRef,
  fileReadGenerationRef,
  isVisibleRef,
  openFilesRef,
  outstandingFileReadsRef,
  reloadContent,
  reloadDiff
}: {
  activeContentFileIdRef: MutableRefObject<string | null>
  diffContentsRef: MutableRefObject<Record<string, DiffContent>>
  fileContentsRef: MutableRefObject<Record<string, FileContent>>
  fileReadGenerationRef: MutableRefObject<Record<string, number>>
  isVisibleRef: MutableRefObject<boolean>
  openFilesRef: MutableRefObject<OpenFile[]>
  outstandingFileReadsRef: MutableRefObject<Record<string, number>>
  reloadContent: (file: OpenFile, options?: ReloadContentOptions) => void
  reloadDiff: (file: OpenFile, options?: ReloadContentOptions) => void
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
        if (!file || !isVisibleRef.current) {
          return
        }
        const readsFile =
          unread &&
          (file.mode === 'edit' || file.mode === 'markdown-preview') &&
          file.conflict?.kind !== 'conflict-placeholder' &&
          !hasLiveRead(fileReadGenerationRef.current, outstandingFileReadsRef.current, fileId)
        // A diff tab, or a file's Changes view.
        const readsDiff = diffContentsRef.current[fileId]?.refusedByStoppedDistro !== undefined
        if (!readsFile && !readsDiff) {
          return
        }
        const options = { wakeWslDistro: takeRecentFilePickWake(file.id, file.worktreeId) }
        if (readsFile) {
          reloadContent(file, options)
        }
        if (readsDiff) {
          reloadDiff(file, options)
        }
      }),
    [
      activeContentFileIdRef,
      diffContentsRef,
      fileContentsRef,
      fileReadGenerationRef,
      isVisibleRef,
      openFilesRef,
      outstandingFileReadsRef,
      reloadContent,
      reloadDiff
    ]
  )
}
