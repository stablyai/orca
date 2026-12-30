import { isEditorContentAtBaseline } from '../../model-lifetime/buffer-text/editor-content-dirty-state'
import { afterEmptyDiffSave } from '../../diff/sections/diff-section-bom-history'
import { useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import type React from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT } from '@/lib/editor/autosave/editor-autosave'
import { joinGitFilePath } from '@/lib/path'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { diffFileText } from '../../diff/monaco-view/diff-model-file-text'
import { diffSectionHasBom, type DiffSection } from '../../diff/sections/diff-section-types'
import type { GitDiffResult } from '#shared/git/diff/git-diff-compare-types'
import { getLargeDiffRenderLimit } from '../../../../../../shared/source-control/diff/large-diff-render-limit'
import {
  getStoredTextDiffContent,
  getStoredTextDiffResult,
  isPrunedTextDiffResult
} from '../../diff/large-files/large-diff-section-content'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { combinedDiffSectionSaveOperation } from '../load-sections/combined-diff-section-connection'
import {
  EDITOR_NOT_SAVED_MESSAGE,
  editorSaveRefusalMessage,
  isEditorSaveOwnerChangedError,
  observeRemoteEditorSaveOutcome,
  writeEditorSave,
  type EditorSaveResult,
  type EditorSaveTrigger
} from '../../save/queue/editor-save-disk-precondition'
import { withEditorFileWriteLock } from '../../save/queue/editor-file-write-lock'
import { isPhysicalFileHeld, wasGitDiscardedSince } from '../../autosave/editor-autosave-holds'
import { editorPhysicalFileKey } from '@/lib/editor/autosave/editor-physical-file-key'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { confirmEditorUtf8Conversion } from '../../save/commands/editor-file-save-attempt'
import { formatCombinedDiffSection } from './format-combined-diff-section'
import { shownCombinedDiffSaves } from './shown-combined-diff-saves'
import { useCombinedDiffAutoSave } from './use-combined-diff-auto-save'

/** A diff too large to show drops its text once saved, so its '' must not count as an edit. */
function isSavedWithoutText(section: DiffSection): boolean {
  return !section.dirty && !!section.diffResult && isPrunedTextDiffResult(section.diffResult)
}

// Keyed by the loaded result a save replaces; outlives the view, whose remembered sections miss a save that ends after it closed.
const writtenByLoadedResult = new WeakMap<
  GitDiffResult,
  { operation: DiffSection['operation']; content: string }
>()

type SectionSaveTrigger = Extract<EditorSaveTrigger, 'user' | 'stage' | 'autosave'>

export function useCombinedDiffSectionSave({
  file,
  isVisible,
  sections,
  sectionsRef,
  setSections
}: {
  file: OpenFile
  isVisible: boolean
  sections: readonly DiffSection[]
  sectionsRef: React.RefObject<DiffSection[]>
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
}) {
  const modifiedEditorsRef = useRef<Map<number, monacoEditor.IStandaloneCodeEditor>>(new Map())
  const runSectionSave = useCallback(
    async (
      sectionKey: string,
      mode: 'overwrite' | 'convert' | 'overwrite-convert' | undefined,
      operation: NonNullable<DiffSection['operation']>,
      trigger: SectionSaveTrigger
    ): Promise<EditorSaveResult | undefined> => {
      // Why by key: rows can be rebuilt while a save waits; a gone section is not saved.
      const index = sectionsRef.current.findIndex((s) => s.key === sectionKey)
      const section = sectionsRef.current[index]
      if (!section || section.operation !== operation) {
        return undefined
      }
      const modifiedEditor = modifiedEditorsRef.current.get(index)
      // Why: edits live in modifiedContent; the diff result keeps the text loaded from (or last
      // written to) disk, unless a large diff pruned it, in which case no version is known.
      // Why first: an earlier save of this section may have written it before state caught up.
      const previousWrite = section.diffResult
        ? writtenByLoadedResult.get(section.diffResult)
        : undefined
      const writtenContent =
        previousWrite?.operation === operation ? previousWrite.content : undefined
      if (
        !modifiedEditor &&
        !section.dirty &&
        (writtenContent === undefined ||
          writtenContent === section.modifiedContent ||
          isSavedWithoutText(section))
      ) {
        return 'written'
      }

      const absolutePath = joinGitFilePath(file.filePath, section.path)
      const loadedResult =
        section.diffResult?.kind === 'text' && !isPrunedTextDiffResult(section.diffResult)
          ? section.diffResult
          : undefined
      const loaded = writtenContent ?? loadedResult?.modifiedContent
      const editorText = (): string | undefined =>
        modifiedEditor?.getModel()
          ? diffFileText(
              loaded ?? section.modifiedContent,
              modifiedEditor.getValue(),
              diffSectionHasBom(section)
            )
          : undefined
      let content = editorText() ?? section.modifiedContent
      const clearsBom = content === '' && diffSectionHasBom(section)
      const model = clearsBom ? modifiedEditor?.getModel() : undefined
      const emptyVersion = model
        ? { modelId: model.id, emptyVersion: model.getAlternativeVersionId() }
        : clearsBom
          ? section.bom?.cleared
          : undefined
      const utf8DiskSignature =
        writtenContent === undefined ? loadedResult?.modifiedUtf8DiskSignature : undefined
      const markConflict = (): void =>
        setSections((prev) =>
          prev.map((s) =>
            s.key === sectionKey && s.operation === operation ? { ...s, saveConflict: true } : s
          )
        )
      const overwrite = mode === 'overwrite' || mode === 'overwrite-convert'
      if (loaded === undefined && !overwrite) {
        markConflict()
        return 'blocked-stale'
      }
      let isRemoteTarget =
        operation.context.target.kind === 'environment' ||
        Boolean(file.runtimeEnvironmentId?.trim())
      try {
        const writer = combinedDiffSectionSaveOperation(file, section.path, operation)
        isRemoteTarget = writer.context.target.kind === 'environment'
        const beforeConnectionGeneration = writer.activeConnectionGeneration()
        let provenRuntimeId: string | undefined
        const fileKey = editorPhysicalFileKey(useAppStore.getState(), writer.file, absolutePath)
        const isAutoSaveBlocked = (): boolean =>
          trigger === 'autosave' &&
          (isPhysicalFileHeld(fileKey) ||
            wasGitDiscardedSince(fileKey, section.typedAtGitDiscardCount ?? 0))
        const writeResult = await withEditorFileWriteLock(fileKey, async () => {
          writer.assertCurrent()
          const formatted = await formatCombinedDiffSection({
            viewId: file.id,
            section,
            absolutePath,
            context: writer.mutationContext(),
            trigger,
            typed: content,
            modifiedEditor,
            editorText,
            // Why not the open tab: a save started before it closed still has to reach the disk.
            assertCurrent: writer.assertAuthorityCurrent,
            onProvenRuntime: (runtimeId) => {
              provenRuntimeId = runtimeId
            },
            isAutoSaveBlocked,
            setSections
          })
          if (formatted === null) {
            return null
          }
          content = formatted
          return writeEditorSave(
            {
              ...writer.mutationContext(),
              // The server that formatted the text has to be the one that writes it.
              ...(provenRuntimeId && { expectedEnvironmentRuntimeId: provenRuntimeId })
            },
            absolutePath,
            content,
            undefined,
            overwrite || loaded === undefined
              ? { kind: 'explicit-overwrite', convertToUtf8: mode === 'overwrite-convert' }
              : {
                  kind: 'guarded',
                  signature: utf8DiskSignature ?? getDiskBaselineSignature(loaded),
                  allowMissing: false,
                  // Why: text without U+FFFD decoded losslessly, so only U+FFFD needs the host's byte check.
                  requireLosslessUtf8:
                    mode !== 'convert' &&
                    (utf8DiskSignature !== undefined || loaded.includes('\uFFFD'))
                },
            (runtimeId) => {
              provenRuntimeId = runtimeId
              writer.assertAuthorityCurrent(runtimeId)
            }
          )
        })
        if (!writeResult) {
          return 'failed'
        }
        if (!writeResult.ok) {
          if (writeResult.diskConflict === 'not-utf8') {
            return 'not-utf8'
          }
          markConflict()
          return 'blocked-stale'
        }
        try {
          writer.assertCurrent(provenRuntimeId)
        } catch (err) {
          observeRemoteEditorSaveOutcome({ kind: 'error', error: err, isRemote: isRemoteTarget })
          return undefined
        }
        observeRemoteEditorSaveOutcome({
          kind: 'written',
          operation: writer,
          beforeConnectionGeneration
        })
        // Why: the section list can be rebuilt while the write is pending, so re-resolve
        // by key — the captured index may now point at a different file.
        const savedIndex = sectionsRef.current.findIndex(
          (s) => s.key === sectionKey && s.operation === operation
        )
        if (savedIndex === -1) {
          return 'written'
        }
        const replacedResult = sectionsRef.current[savedIndex].diffResult
        if (replacedResult) {
          writtenByLoadedResult.set(replacedResult, { operation, content })
        }
        setSections((prev) =>
          prev.map((s) => {
            if (s.key !== sectionKey || s.operation !== operation || isSavedWithoutText(s)) {
              return s
            }
            const written =
              s.diffResult?.kind === 'text'
                ? {
                    ...s.diffResult,
                    modifiedContent: content,
                    modifiedUtf8DiskSignature: undefined
                  }
                : null
            // A repeat save of plain text can finish after undo restores an earlier marked blank.
            const savedEmpty =
              emptyVersion ??
              (content === '' && s.modifiedContent === '' && s.bom?.present
                ? s.bom.cleared
                : undefined)
            const saved =
              savedEmpty && s.bom
                ? { ...s, bom: afterEmptyDiffSave(s.bom, savedEmpty, s.modifiedContent) }
                : s
            // Undo during a write can return to the previous baseline, which is no longer on disk.
            if (s.modifiedContent !== content) {
              return written
                ? {
                    ...saved,
                    diffResult: written,
                    dirty: !isEditorContentAtBaseline(s.modifiedContent, written, false),
                    saveConflict: undefined
                  }
                : saved
            }
            if (!written) {
              return { ...saved, dirty: false, saveConflict: undefined }
            }
            const nextLargeDiffRenderLimit = getLargeDiffRenderLimit({
              originalContent: s.originalContent,
              modifiedContent: content
            })
            const storedContent = getStoredTextDiffContent(written, nextLargeDiffRenderLimit)
            return {
              ...saved,
              modifiedContent: storedContent.modifiedContent,
              originalContent: storedContent.originalContent,
              dirty: false,
              saveConflict: undefined,
              diffResult: getStoredTextDiffResult(written, nextLargeDiffRenderLimit),
              largeDiffRenderLimit: nextLargeDiffRenderLimit
            }
          })
        )
        return 'written'
      } catch (err) {
        console.error('Save failed:', err)
        // Why: a section keeps the host it loaded from, so after a reconnect "try again" can't work.
        const ownerChanged = isEditorSaveOwnerChangedError(err)
        observeRemoteEditorSaveOutcome({ kind: 'error', error: err, isRemote: isRemoteTarget })
        if (trigger !== 'user') {
          throw ownerChanged ? err : new Error(EDITOR_NOT_SAVED_MESSAGE)
        }
        toast.error(
          ownerChanged
            ? err.message
            : translate(
                'auto.components.editor.editor.save.failure.notice.8c59ce5075',
                'Failed to save the file. Please try again.'
              )
        )
      }
      return undefined
    },
    [file, sectionsRef, setSections]
  )

  const confirm = useContext(ConfirmationDialogContext)
  // Build each precondition after that section’s prior save settles.
  const sectionSaveChainsRef = useRef(new Map<string, Promise<EditorSaveResult | undefined>>())
  const saveSection = useCallback(
    (
      index: number,
      mode?: 'overwrite',
      trigger: SectionSaveTrigger = 'user'
    ): Promise<EditorSaveResult | undefined> => {
      const section = sectionsRef.current[index]
      const key = section?.key
      const operation = section?.operation
      if (key === undefined || !operation) {
        return Promise.resolve(undefined)
      }
      const chains = sectionSaveChainsRef.current
      // Why catch: a failed Stage save reports to Stage and must not drop the save queued behind it.
      const previous = chains.get(key)?.catch(() => undefined) ?? Promise.resolve()
      const next = previous.then(async () => {
        const result = await runSectionSave(key, mode, operation, trigger)
        // Why: conversion can't be undone, so ask like the editor does; no dialog host means refuse.
        return result === 'not-utf8' &&
          trigger === 'user' &&
          confirm &&
          (await confirmEditorUtf8Conversion(confirm, section.path))
          ? runSectionSave(
              key,
              mode === 'overwrite' ? 'overwrite-convert' : 'convert',
              operation,
              trigger
            )
          : result
      })
      const tracked = next.finally(() => {
        if (chains.get(key) === tracked) {
          chains.delete(key)
        }
      })
      chains.set(key, tracked)
      return tracked
    },
    [confirm, runSectionSave, sectionsRef]
  )
  const handleSectionSave = useCallback(
    async (index: number, mode?: 'overwrite'): Promise<void> => {
      await saveSection(index, mode)
    },
    [saveSection]
  )

  useEffect(() => {
    if (!isVisible) {
      return
    }
    // A save still under way can write text that was undone since, so its section counts as unsaved.
    const isUnsaved = (s: DiffSection): boolean =>
      s.dirty || sectionSaveChainsRef.current.has(s.key)
    const saveSections = async (paths: ReadonlySet<string>): Promise<void> => {
      const unsaved = sectionsRef.current.filter((s) => paths.has(s.path) && isUnsaved(s))
      for (const { key } of unsaved) {
        const index = sectionsRef.current.findIndex((s) => s.key === key && isUnsaved(s))
        const result = index === -1 ? 'written' : await saveSection(index, undefined, 'stage')
        if (result !== 'written') {
          throw new Error(editorSaveRefusalMessage(result))
        }
      }
    }
    // Why: Revert Block leaves the focus outside the file, so the save shortcut reaches the tab instead of a section.
    const saveOnShortcut = (event: Event): void => {
      if (event instanceof CustomEvent && event.detail?.fileId === file.id) {
        for (const [index, section] of sectionsRef.current.entries()) {
          if (isUnsaved(section)) {
            void saveSection(index)
          }
        }
      }
    }
    shownCombinedDiffSaves.set(saveSections, file)
    window.addEventListener(ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT, saveOnShortcut)
    return () => {
      shownCombinedDiffSaves.delete(saveSections)
      window.removeEventListener(ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT, saveOnShortcut)
    }
  }, [file, isVisible, saveSection, sectionsRef])

  useCombinedDiffAutoSave({ saveSection, sections, sectionsRef })

  const handleSectionSaveRef = useRef(handleSectionSave)
  useLayoutEffect(() => {
    handleSectionSaveRef.current = handleSectionSave
  }, [handleSectionSave])

  return { handleSectionSaveRef, modifiedEditorsRef }
}
