import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { DiffContent, FileContent } from '../loading/editor-panel-content-types'
import { pruneClosedRecordEntries } from '../loading/editor-panel-content-cache'

export function usePruneClosedEditorContent(
  openFiles: OpenFile[],
  fileLoadRetryAttemptsRef: MutableRefObject<Record<string, number>>,
  fileReadGenerationRef: MutableRefObject<Record<string, number>>,
  diffReadGenerationRef: MutableRefObject<Record<string, number>>,
  setFileContents: Dispatch<SetStateAction<Record<string, FileContent>>>,
  setDiffContents: Dispatch<SetStateAction<Record<string, DiffContent>>>
): void {
  const previousOpenFileIdsRef = useRef<ReadonlyMap<string, OpenFile> | null>(null)

  useEffect(() => {
    const openIds = openFileIndex(openFiles)
    for (const fileId of Object.keys(fileLoadRetryAttemptsRef.current)) {
      if (!openIds.has(fileId)) {
        delete fileLoadRetryAttemptsRef.current[fileId]
      }
    }
    // Conflict-review IDs can lack tabs; prune generations only when their tab closes.
    for (const fileId of Object.keys(fileReadGenerationRef.current)) {
      if (previousOpenFileIdsRef.current?.has(fileId) && !openIds.has(fileId)) {
        delete fileReadGenerationRef.current[fileId]
      }
    }
    for (const fileId of Object.keys(diffReadGenerationRef.current)) {
      if (previousOpenFileIdsRef.current?.has(fileId) && !openIds.has(fileId)) {
        delete diffReadGenerationRef.current[fileId]
      }
    }
    previousOpenFileIdsRef.current = openIds
    setFileContents((prev) => pruneClosedRecordEntries(prev, openIds))
    setDiffContents((prev) => pruneClosedRecordEntries(prev, openIds))
  }, [
    diffReadGenerationRef,
    fileLoadRetryAttemptsRef,
    fileReadGenerationRef,
    previousOpenFileIdsRef,
    openFiles,
    setDiffContents,
    setFileContents
  ])
}
