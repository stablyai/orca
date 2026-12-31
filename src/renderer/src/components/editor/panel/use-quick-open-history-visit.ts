import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { resolveEditorModelOwner } from '@/lib/editor/monaco/editor-model-owner'
import { recordQuickOpenFileVisit } from '@/lib/files/search/quick-open-file-history'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { FileContent } from '../loading/editor-panel-content-types'

export function useQuickOpenHistoryVisit(
  file: OpenFile | null,
  content: FileContent | undefined,
  visible: boolean
): void {
  const recordedVisit = useRef<string | null>(null)
  useEffect(() => {
    if (!visible || file?.mode !== 'edit' || file.isUntitled) {
      recordedVisit.current = null
      return
    }

    const state = useAppStore.getState()
    const { hostId, environmentId } = resolveEditorModelOwner(file, state)
    const visit = JSON.stringify([
      file.id,
      file.worktreeId,
      file.filePath,
      file.relativePath,
      hostId,
      environmentId
    ])
    const isNewVisit = recordedVisit.current !== visit
    if (isNewVisit) {
      recordedVisit.current = null
    }
    if (
      content &&
      !content.loadError &&
      !content.isStale &&
      recordQuickOpenFileVisit(state, file, isNewVisit)
    ) {
      recordedVisit.current = visit
    }
  }, [file, content, visible])
}
