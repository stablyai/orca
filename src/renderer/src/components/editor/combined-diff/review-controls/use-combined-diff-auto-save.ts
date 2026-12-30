import { useEffect, useRef } from 'react'
import type React from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeAutoSaveDelayMs } from '@/lib/editor/autosave/editor-autosave'
import type { DiffSection } from '../../diff/sections/diff-section-types'

const canAutoSave = (section: DiffSection): boolean => section.dirty && !section.saveConflict

const textsToAutoSave = (sections: readonly DiffSection[]): string[] =>
  sections.filter(canAutoSave).map((section) => section.modifiedContent)

export function useCombinedDiffAutoSave({
  saveSection,
  sections,
  sectionsRef
}: {
  saveSection: (index: number, mode: undefined, trigger: 'autosave') => Promise<unknown>
  sections: readonly DiffSection[]
  sectionsRef: React.RefObject<DiffSection[]>
}): void {
  const autoSaveDelayMs = useAppStoreKey('settings', (settings) =>
    settings?.editorAutoSave ? normalizeAutoSaveDelayMs(settings.editorAutoSaveDelayMs) : null
  )
  // Stays the same while sections load or fold, so only typing starts the pause again.
  const unsavedTexts = useShallow(textsToAutoSave)(sections)
  const autoSaveRunRef = useRef(Promise.resolve())
  // The autosave controller saves the drafts of open files; text typed here is only in the sections.
  useEffect(() => {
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
  }, [autoSaveDelayMs, saveSection, sectionsRef, unsavedTexts])
}
