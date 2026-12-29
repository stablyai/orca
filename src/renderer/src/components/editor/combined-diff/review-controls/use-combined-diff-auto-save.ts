import { useEffect, useRef } from 'react'
import type React from 'react'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { joinGitFilePath } from '@/lib/path'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  normalizeAutoSaveDelayMs,
  ORCA_EDITOR_QUIESCE_FILE_SAVES_EVENT,
  type EditorSaveQuiesceDetail
} from '@/lib/editor/autosave/editor-autosave'
import { editorPhysicalFileKey } from '@/lib/editor/autosave/editor-physical-file-key'
import { pathMutationHoldKeys } from '../../autosave/editor-autosave-holds'
import type { DiffSection } from '../../diff/sections/diff-section-types'

const canAutoSave = (section: DiffSection): boolean => section.dirty && !section.saveConflict

const textsToAutoSave = (sections: readonly DiffSection[]): string[] =>
  sections.filter(canAutoSave).map((section) => section.modifiedContent)

export function useCombinedDiffAutoSave({
  file,
  saveSection,
  sections,
  sectionsRef,
  stoppedAutoSavesRef
}: {
  file: OpenFile
  saveSection: (index: number, mode: undefined, trigger: 'autosave') => Promise<unknown>
  sections: readonly DiffSection[]
  sectionsRef: React.RefObject<DiffSection[]>
  /** By section, the text a Git discard found waiting: only new typing saves that section again. */
  stoppedAutoSavesRef: React.RefObject<Map<string, string>>
}): void {
  const autoSaveDelayMs = useAppStoreKey('settings', (settings) =>
    settings?.editorAutoSave ? normalizeAutoSaveDelayMs(settings.editorAutoSaveDelayMs) : null
  )
  // Stays the same while sections load or fold, so only typing starts the pause again.
  const unsavedTexts = useShallow(textsToAutoSave)(sections)
  useEffect(() => {
    const stopAutoSaves = (event: Event): void => {
      if (!(event instanceof CustomEvent)) {
        return
      }
      const target: EditorSaveQuiesceDetail = event.detail
      const waiting = sectionsRef.current.filter(canAutoSave)
      if ('fileId' in target || waiting.length === 0) {
        return
      }
      const state = useAppStore.getState()
      const keys = pathMutationHoldKeys(state, target)
      for (const { key, path, operation, modifiedContent } of waiting) {
        const filePath = joinGitFilePath(file.filePath, path)
        const fileKey = editorPhysicalFileKey(state, operation?.file ?? file, filePath)
        if (fileKey !== null && keys.has(fileKey)) {
          stoppedAutoSavesRef.current.set(key, modifiedContent)
        }
      }
    }
    window.addEventListener(ORCA_EDITOR_QUIESCE_FILE_SAVES_EVENT, stopAutoSaves)
    return () => window.removeEventListener(ORCA_EDITOR_QUIESCE_FILE_SAVES_EVENT, stopAutoSaves)
  }, [file, sectionsRef, stoppedAutoSavesRef])

  const autoSaveRunRef = useRef(Promise.resolve())
  // The autosave controller saves the drafts of open files; text typed here is only in the sections.
  useEffect(() => {
    const stopped = stoppedAutoSavesRef.current
    for (const [key, text] of stopped) {
      const section = sectionsRef.current.find((s) => s.key === key)
      if (!section || !canAutoSave(section) || section.modifiedContent !== text) {
        stopped.delete(key)
      }
    }
    if (autoSaveDelayMs === null || unsavedTexts.length === 0) {
      return
    }
    const timer = window.setTimeout(() => {
      autoSaveRunRef.current = autoSaveRunRef.current.then(async () => {
        for (const { key } of sectionsRef.current.filter(canAutoSave)) {
          const index = sectionsRef.current.findIndex((s) => s.key === key && canAutoSave(s))
          if (index !== -1) {
            // The section stays unsaved and marked, and more typing tries again.
            await saveSection(index, undefined, 'autosave').catch(() => {})
          }
        }
      })
    }, autoSaveDelayMs)
    return () => window.clearTimeout(timer)
  }, [autoSaveDelayMs, saveSection, sectionsRef, stoppedAutoSavesRef, unsavedTexts])
}
