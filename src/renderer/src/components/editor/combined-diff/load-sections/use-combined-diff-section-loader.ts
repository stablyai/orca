import { useCallback, useEffect } from 'react'
import type React from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitDiffResult } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { getLargeDiffRenderLimit } from '../../../../../../shared/source-control/diff/large-diff-render-limit'
import {
  getStoredTextDiffContent,
  getStoredTextDiffResult
} from '../../diff/large-files/large-diff-section-content'
import { hasOpenDiffCommentDraft } from '../../../diff-comments/diff-comment-view-zone-entry'
import { removeDiffSectionMeasuredHeight } from '../../diff/sections/diff-section-height-cache'
import { diffSectionModelPathBase } from '../../diff/sections/diff-section-model-path'
import type { CombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import { fetchCombinedDiffSection } from './fetch-combined-diff-section'
import {
  getDiffSectionLoadErrorMessage,
  getDiffSectionLoadErrorResult
} from './combined-diff-section-load-timeout'
import { getInitialCombinedDiffSectionLoadIndices } from './combined-diff-initial-section-load'
import {
  canEditorTakeReload,
  hasUnsavedEdit,
  isUnchangedDiffSectionReload,
  unclaimedContentGeneration
} from './combined-diff-section-load-state'
import { isRetiredReload, takeIndexPin } from './combined-diff-index-pin'
import type { CombinedDiffSectionLoadRegistry } from './combined-diff-section-load-registry'
import { acquireCombinedDiffSectionOperation } from './combined-diff-section-connection'
import type { CombinedDiffLoadRequest } from './combined-diff-load-scheduler'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { gitDiffEncodingKey } from '../../../../../../shared/git/diff/git-diff-encoding'
import { gitDiffEncodingFromSettings as readEncoding } from '@/runtime/source-control/git/runtime-git-diff-client'

export function useCombinedDiffSectionLoader({
  entrySet,
  file,
  isVisible,
  generation,
  registry,
  sectionCount,
  setSectionHeights,
  setSections
}: {
  entrySet: CombinedDiffEntrySet
  file: OpenFile
  isVisible: boolean
  generation: number
  registry: CombinedDiffSectionLoadRegistry
  sectionCount: number
  setSectionHeights: React.Dispatch<React.SetStateAction<Record<number, number>>>
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
}): {
  loadSection: (index: number) => void
  loadDeferredSection: (index: number) => void
} {
  const {
    branchCompare,
    commitCompare,
    entries,
    entrySignature,
    isAllMode,
    isBranchMode,
    isCommitMode
  } = entrySet
  const {
    deferredLoadRequestsRef,
    generationRef,
    loadSchedulerRef,
    loadSectionRef,
    loadedIndicesRef,
    loadingIndicesRef,
    modifiedEditorsRef,
    pendingIndexOidReloadsRef,
    requestSectionReloadRef,
    sectionLoadTokensRef,
    sectionsRef,
    supersededLoadIndicesRef
  } = registry
  const encodingKey = useAppStoreKey('settings', (s) => gitDiffEncodingKey(readEncoding(s)))

  const loadSectionNow = useCallback(
    async (index: number) => {
      if (sectionsRef.current[index]?.loadOnDemand && !deferredLoadRequestsRef.current.has(index)) {
        return
      }
      deferredLoadRequestsRef.current.delete(index)
      const section = sectionsRef.current[index]
      const expectedEncoding = readEncoding(useAppStore.getState().settings)
      const readEncodingKey = gitDiffEncodingKey(expectedEncoding)
      const encodingChanged = section?.encodingKey !== readEncodingKey
      if (
        hasUnsavedEdit(section) ||
        (section?.diffResult && encodingChanged && !isVisible) ||
        (loadedIndicesRef.current.has(index) && !encodingChanged) ||
        loadingIndicesRef.current.has(index)
      ) {
        return
      }
      const indexPins = pendingIndexOidReloadsRef.current
      const indexPin = takeIndexPin(indexPins, index, encodingChanged)
      // Continuations keep a pin left by a mid-flight status request; explicit requests cleared it.
      const reloadAgain = (): void => requestSectionReloadRef.current(index, indexPins.get(index))

      const gen = generationRef.current
      const loadToken = sectionLoadTokensRef.current.get(index) ?? 0
      const entry = entries[index]
      if (!entry) {
        return
      }
      const readLiveStatus = () => useAppStore.getState().gitStatusByWorktree[file.worktreeId]
      const isRetired = (): boolean =>
        isRetiredReload(
          sectionsRef.current[index],
          readLiveStatus,
          entry,
          indexPin,
          encodingChanged
        )
      // A reload retired before the read (commit, unstage) would only fetch a body the settle check discards.
      if (isRetired()) {
        supersededLoadIndicesRef.current.delete(index)
        loadedIndicesRef.current.add(index)
        return
      }
      loadingIndicesRef.current.add(index)

      let result: GitDiffResult
      let operation: ReturnType<typeof acquireCombinedDiffSectionOperation> | undefined
      let error: string | undefined
      try {
        operation = acquireCombinedDiffSectionOperation(file, entry.path)
        const loaded = await fetchCombinedDiffSection({
          branchCompare,
          commitCompare,
          entry,
          file,
          isAllMode,
          isBranchMode,
          isCommitMode,
          encoding: expectedEncoding,
          operation
        })
        result = loaded.result
        operation = loaded.operation
      } catch (err) {
        error = getDiffSectionLoadErrorMessage(err)
        result = getDiffSectionLoadErrorResult()
      }

      if (generationRef.current !== gen) {
        // Generation reset already cleared the set; a newer load may now own this index.
        return
      }
      loadingIndicesRef.current.delete(index)
      const nextSettings = useAppStore.getState().settings
      if (readEncodingKey !== gitDiffEncodingKey(readEncoding(nextSettings))) {
        queueMicrotask(reloadAgain)
        return
      }
      try {
        operation?.assertCurrent()
      } catch {
        return
      }
      const invalidatedMidFlight = (sectionLoadTokensRef.current.get(index) ?? 0) !== loadToken
      // A pinned refetch may be discarded at settle, so a first load keeps its body as the fallback.
      const keepsFirstBody = !sectionsRef.current[index]?.diffResult && indexPins.has(index)
      if (invalidatedMidFlight && !keepsFirstBody && !supersededLoadIndicesRef.current.has(index)) {
        // Refetch once at settlement after mid-flight invalidation rather than racing a duplicate load.
        supersededLoadIndicesRef.current.add(index)
        reloadAgain()
        return
      }
      // Sustained writes can invalidate every fetch; commit after one discard and refetch again to avoid starving visible updates.
      supersededLoadIndicesRef.current.delete(index)
      // User edits outrank incoming disk content.
      if (hasUnsavedEdit(sectionsRef.current[index])) {
        loadedIndicesRef.current.add(index)
        return
      }
      // Only a save or a retry replaces the loaded body meanwhile, so this read may predate it.
      if (sectionsRef.current[index]?.diffResult !== section?.diffResult) {
        reloadAgain()
        return
      }
      if (invalidatedMidFlight) {
        queueMicrotask(reloadAgain)
      }
      if (isRetired()) {
        loadedIndicesRef.current.add(index)
        return
      }
      const largeDiffRenderLimit =
        !error && result.kind === 'text'
          ? (result.largeDiffRenderLimit ??
            getLargeDiffRenderLimit({
              originalContent: result.originalContent,
              modifiedContent: result.modifiedContent
            }))
          : null
      const storedContent = getStoredTextDiffContent(result, largeDiffRenderLimit)
      const storedResult = getStoredTextDiffResult(result, largeDiffRenderLimit)
      loadedIndicesRef.current.add(index)
      const current = sectionsRef.current[index]
      // Identical revalidation must not swap Monaco models or remeasure an unchanged row.
      const wasShowingContent = current !== undefined && !current.loading
      const reloaded = {
        diffResult: storedResult,
        error,
        largeDiffRenderLimit,
        originalContent: storedContent.originalContent,
        modifiedContent: storedContent.modifiedContent
      }
      if (wasShowingContent && isUnchangedDiffSectionReload(current, reloaded)) {
        const metadataChanged =
          current.encodingKey !== readEncodingKey ||
          JSON.stringify(current.operation?.provenance) !== JSON.stringify(operation?.provenance)
        // Persist the loaded index while retaining unchanged bodies and their models.
        setSections((prev) => {
          try {
            operation?.assertCurrent()
          } catch {
            return prev
          }
          // An accepted reload, unchanged or not, is the refresh a stale baseline waits for.
          return prev.map((section, i) =>
            i === index &&
            !hasUnsavedEdit(section) &&
            (metadataChanged || section.baselineStale || section.unreadSinceReopen)
              ? {
                  ...section,
                  operation,
                  encodingKey: readEncodingKey,
                  baselineStale: undefined,
                  unreadSinceReopen: undefined
                }
              : section
          )
        })
        return
      }
      const editor = modifiedEditorsRef.current.get(index)
      // A new editor would drop the keyboard while someone types in this one.
      // An open note still needs one: the swap is what moves the note with its line.
      const keepsEditor =
        wasShowingContent &&
        editor !== undefined &&
        !hasOpenDiffCommentDraft(editor) &&
        canEditorTakeReload(editor.getModel(), current, reloaded)
      const rebuildsEditor = wasShowingContent && !keepsEditor
      if (rebuildsEditor) {
        setSectionHeights((prev) => removeDiffSectionMeasuredHeight(prev, index))
      }
      let contentGeneration = current?.contentGeneration
      // Another pane may hold unsaved text under the next path; it must not show as this read's text.
      if (current && (rebuildsEditor || (current.loading && contentGeneration))) {
        contentGeneration = unclaimedContentGeneration(
          (contentGeneration ?? 0) + (rebuildsEditor ? 1 : 0),
          { ...current, ...reloaded, bom: undefined },
          (generation) => diffSectionModelPathBase(current, file.worktreeId, file.id, generation)
        )
      }
      setSections((prev) => {
        try {
          operation?.assertCurrent()
        } catch {
          return prev
        }
        return prev.map((s, i) =>
          i === index && !hasUnsavedEdit(s)
            ? {
                ...s,
                diffResult: storedResult,
                encodingKey: readEncodingKey,
                operation,
                originalContent: storedContent.originalContent,
                modifiedContent: storedContent.modifiedContent,
                bom: undefined,
                loading: false,
                error,
                largeDiffRenderLimit,
                baselineStale: undefined,
                unreadSinceReopen: undefined,
                // Changed content needs a fresh generation because model paths otherwise retain the old snapshot.
                contentGeneration
              }
            : s
        )
      })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      branchCompare?.baseOid,
      branchCompare?.headOid,
      branchCompare?.mergeBase,
      entries,
      commitCompare?.commitOid,
      commitCompare?.parentOid,
      file.filePath,
      file.id,
      file.runtimeEnvironmentId,
      file.worktreeId,
      isAllMode,
      isBranchMode,
      isCommitMode,
      isVisible
    ]
  )
  loadSectionRef.current = loadSectionNow

  const loadSection = useCallback(
    (index: number, options: CombinedDiffLoadRequest = { viewportOnly: true }) => {
      if (sectionsRef.current[index]?.collapsed || sectionsRef.current[index]?.loadOnDemand) {
        return
      }
      if (sectionsRef.current[index]?.encodingKey !== encodingKey) {
        if (!isVisible && sectionsRef.current[index]?.diffResult) {
          return
        }
        loadedIndicesRef.current.delete(index)
      }
      loadSchedulerRef.current.request(index, options)
    },
    [encodingKey, isVisible, loadedIndicesRef, loadSchedulerRef, sectionsRef]
  )

  const loadDeferredSection = useCallback(
    (index: number): void => {
      const section = sectionsRef.current[index]
      if (!section?.loadOnDemand) {
        return
      }
      deferredLoadRequestsRef.current.add(index)
      setSections((prev) =>
        prev.map((item, itemIndex) =>
          itemIndex === index ? { ...item, loadOnDemand: false, loading: true } : item
        )
      )
      loadSchedulerRef.current.request(index)
    },
    [deferredLoadRequestsRef, loadSchedulerRef, sectionsRef, setSections]
  )

  useEffect(() => {
    // Queue initial rows deterministically so viewport loading cannot depend on IntersectionObserver delivery.
    const currentSections = sectionsRef.current
    for (let index = 0; index < currentSections.length; index += 1) {
      if (currentSections[index]?.loading && loadedIndicesRef.current.has(index)) {
        loadedIndicesRef.current.delete(index)
      }
    }

    const initialIndices = getInitialCombinedDiffSectionLoadIndices({
      sectionCount: currentSections.length,
      loadedIndices: loadedIndicesRef.current
    })

    for (const index of initialIndices) {
      if (!currentSections[index]?.collapsed) {
        loadSection(index, { viewportOnly: false })
      }
    }
  }, [entrySignature, generation, loadSection, loadedIndicesRef, sectionCount, sectionsRef])

  return { loadSection, loadDeferredSection }
}
