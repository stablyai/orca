import { useCallback, useContext, useLayoutEffect, useRef } from 'react'
import type React from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import { useAppStore } from '@/store'
import { joinPath } from '@/lib/path'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { getLargeDiffRenderLimit } from '../../../../../../shared/source-control/diff/large-diff-render-limit'
import {
  getStoredTextDiffContent,
  getStoredTextDiffResult,
  isPrunedTextDiffResult
} from '../../diff/large-files/large-diff-section-content'
import { removeDiffSectionMeasuredHeight } from '../../diff/sections/diff-section-height-cache'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { writeEditorSave } from '../../save/queue/editor-save-disk-precondition'
import { withEditorFileWriteLock } from '../../save/queue/editor-file-write-lock'
import { editorPathHoldKey } from '../../autosave/editor-autosave-holds'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { confirmEditorUtf8Conversion } from '../../save/commands/editor-file-save-attempt'
import { confirmPushedStackCommitRewrite } from '../../stack-commit-edit/stack-commit-pushed-consent'
import { saveStackCommitFile } from '../../stack-commit-edit/stack-commit-save'

export function useCombinedDiffSectionSave({
  file,
  sectionsRef,
  setSectionHeights,
  setSections
}: {
  file: OpenFile
  sectionsRef: React.RefObject<DiffSection[]>
  setSectionHeights: React.Dispatch<React.SetStateAction<Record<number, number>>>
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
}) {
  const confirm = useContext(ConfirmationDialogContext)
  const modifiedEditorsRef = useRef<Map<number, monacoEditor.IStandaloneCodeEditor>>(new Map())
  const writtenBySectionRef = useRef(
    new Map<string, { operation: DiffSection['operation']; content: string }>()
  )
  // Advance a saved section's baseline; typing during the save stays dirty.
  const applySavedSection = useCallback(
    (
      sectionKey: string,
      operation: NonNullable<DiffSection['operation']>,
      content: string
    ): void => {
      // Why: the section list can be rebuilt while the write is pending, so re-resolve
      // by key — the captured index may now point at a different file.
      const savedIndex = sectionsRef.current.findIndex(
        (s) => s.key === sectionKey && s.operation === operation
      )
      if (savedIndex === -1) {
        return
      }
      writtenBySectionRef.current.set(sectionKey, { operation, content })
      setSectionHeights((prev) => removeDiffSectionMeasuredHeight(prev, savedIndex))
      setSections((prev) =>
        prev.map((s) => {
          if (s.key !== sectionKey || s.operation !== operation) {
            return s
          }
          const written =
            s.diffResult?.kind === 'text' ? { ...s.diffResult, modifiedContent: content } : null
          // Typing during the write is newer intent; advance only the baseline.
          if (s.modifiedContent !== content) {
            return written ? { ...s, diffResult: written, saveConflict: undefined } : s
          }
          if (!written) {
            return { ...s, dirty: false, saveConflict: undefined }
          }
          const nextLargeDiffRenderLimit = getLargeDiffRenderLimit({
            originalContent: s.originalContent,
            modifiedContent: content
          })
          const storedContent = getStoredTextDiffContent(written, nextLargeDiffRenderLimit)
          return {
            ...s,
            modifiedContent: storedContent.modifiedContent,
            originalContent: storedContent.originalContent,
            dirty: false,
            saveConflict: undefined,
            diffResult: getStoredTextDiffResult(written, nextLargeDiffRenderLimit),
            largeDiffRenderLimit: nextLargeDiffRenderLimit
          }
        })
      )
    },
    [sectionsRef, setSectionHeights, setSections]
  )
  const runSectionSave = useCallback(
    async (
      sectionKey: string,
      mode: 'overwrite' | 'convert' | undefined,
      operation: NonNullable<DiffSection['operation']>
    ): Promise<'not-utf8' | undefined> => {
      // Why by key: rows can be rebuilt while a save waits; a gone section is not saved.
      const index = sectionsRef.current.findIndex((s) => s.key === sectionKey)
      const section = sectionsRef.current[index]
      if (!section || section.operation !== operation) {
        return undefined
      }
      const modifiedEditor = modifiedEditorsRef.current.get(index)
      if (!modifiedEditor && !section.dirty) {
        return undefined
      }

      const content = modifiedEditor?.getValue() ?? section.modifiedContent
      if (file.diffSource === 'combined-commit') {
        if (
          (await confirmPushedStackCommitRewrite(file, section.path, confirm)) &&
          (await saveStackCommitFile(useAppStore, file, section.path, content))
        ) {
          applySavedSection(sectionKey, operation, content)
        }
        return undefined
      }
      const absolutePath = joinPath(file.filePath, section.path)
      // Why: edits live in modifiedContent; the diff result keeps the text loaded from (or last
      // written to) disk, unless a large diff pruned it, in which case no version is known.
      // Why first: a save earlier in this section's chain wrote it, maybe before state caught up.
      const previousWrite = writtenBySectionRef.current.get(section.key)
      const loaded =
        (previousWrite?.operation === operation ? previousWrite.content : undefined) ??
        (section.diffResult?.kind === 'text' && !isPrunedTextDiffResult(section.diffResult)
          ? section.diffResult.modifiedContent
          : undefined)
      const markConflict = (): void =>
        setSections((prev) =>
          prev.map((s) =>
            s.key === sectionKey && s.operation === operation ? { ...s, saveConflict: true } : s
          )
        )
      if (loaded === undefined && mode !== 'overwrite') {
        markConflict()
        return undefined
      }
      try {
        operation.assertCurrent()
        const writeResult = await withEditorFileWriteLock(
          editorPathHoldKey(useAppStore.getState(), operation.file, absolutePath),
          () => {
            operation.assertCurrent()
            return writeEditorSave(
              operation.mutationContext(),
              absolutePath,
              content,
              undefined,
              mode === 'overwrite' || loaded === undefined
                ? { kind: 'explicit-overwrite' }
                : {
                    kind: 'guarded',
                    signature: getDiskBaselineSignature(loaded),
                    allowMissing: false,
                    // Why: text without U+FFFD decoded losslessly, so only U+FFFD needs the host's byte check.
                    requireLosslessUtf8: mode !== 'convert' && loaded.includes('\uFFFD')
                  }
            )
          }
        )
        if (!writeResult.ok) {
          if (writeResult.diskConflict === 'not-utf8') {
            return 'not-utf8'
          }
          markConflict()
          return undefined
        }
        try {
          operation.assertCurrent()
        } catch {
          return undefined
        }
        applySavedSection(sectionKey, operation, content)
      } catch (err) {
        console.error('Save failed:', err)
      }
      return undefined
    },
    [applySavedSection, confirm, file, sectionsRef, setSections]
  )

  // Build each precondition after that section’s prior save settles.
  const sectionSaveChainsRef = useRef(new Map<string, Promise<void>>())
  const handleSectionSave = useCallback(
    (index: number, mode?: 'overwrite'): Promise<void> => {
      const section = sectionsRef.current[index]
      const key = section?.key
      const operation = section?.operation
      if (key === undefined || !operation) {
        return Promise.resolve()
      }
      const chains = sectionSaveChainsRef.current
      const next = (chains.get(key) ?? Promise.resolve()).then(async () => {
        // Why: conversion can't be undone, so ask like the editor does; no dialog host means refuse.
        if (
          (await runSectionSave(key, mode, operation)) === 'not-utf8' &&
          confirm &&
          (await confirmEditorUtf8Conversion(confirm, section.path))
        ) {
          await runSectionSave(key, 'convert', operation)
        }
      })
      const tracked = next.finally(() => {
        if (chains.get(key) === tracked) {
          chains.delete(key)
          writtenBySectionRef.current.delete(key)
        }
      })
      chains.set(key, tracked)
      return tracked
    },
    [confirm, runSectionSave, sectionsRef]
  )

  const handleSectionSaveRef = useRef(handleSectionSave)
  useLayoutEffect(() => {
    handleSectionSaveRef.current = handleSectionSave
  }, [handleSectionSave])

  return { handleSectionSaveRef, modifiedEditorsRef }
}
