import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import { useAppStore } from '@/store/index'
import { getConnectionIdForFile } from '@/lib/workspace/ownership/connection-context'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
  ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT,
  ORCA_EDITOR_FILE_CACHE_STALE_EVENT,
  ORCA_EDITOR_FILE_SAVED_EVENT,
  type EditorExternalTextReloadDetail,
  type EditorFileSavedDetail,
  type EditorPathMutationTarget
} from '../autosave/editor-autosave'
import type { DiffContent, FileContentPanelState } from '../loading/editor-panel-content-types'
import { pruneClosedRecordEntries } from '../loading/editor-panel-content-cache'
import { isReloadableSingleFileDiffTab } from '../loading/editor-panel-diff-reload'
import { createEditorWatcherReloadCoalescer } from './editor-watcher-reload-coalescer'
import { markFileChangedOnDisk } from './editor-changed-on-disk-mark'
import { hasRecentSelfWrite } from './editor-self-write-registry'
import { isEditorModelDirty } from '../save/queue/editor-save-disk-precondition'
import {
  applySavedEditorTextToState,
  applyStaleSiblingToState,
  externalChangeRecordViewIds,
  pruneClosedFileContentState
} from '../model-lifetime/buffer-text/editor-buffer-adapter'

type EditorViewModeByFile = ReturnType<typeof useAppStore.getState>['editorViewMode']

export type EditorPanelContentLoadOptions = {
  force?: boolean
  externalEventGeneration?: number
  /** The active tab's load or its Retry: a user act that may start a stopped WSL distro. */
  wakeWslDistro?: boolean
}

type UseEditorPanelExternalContentEventsParams = {
  activeContentFileIdRef: MutableRefObject<string | null>
  fileContentStoreRef?: MutableRefObject<{ state: FileContentPanelState } | null>
  fileReadGenerationRef?: MutableRefObject<Record<string, number>>
  invalidateDiffContent: (fileIds: string[]) => void
  invalidateFileContent: (fileIds: string[], invalidationOrder?: number) => void
  isVisibleRef: MutableRefObject<boolean>
  loadDiffContent: (file: OpenFile | null, options?: EditorPanelContentLoadOptions) => Promise<void>
  loadFileContent: (
    filePath: string,
    id: string,
    worktreeId?: string,
    relativePath?: string,
    options?: EditorPanelContentLoadOptions
  ) => Promise<void>
  openFilesRef: MutableRefObject<OpenFile[]>
  editorViewModeRef: MutableRefObject<EditorViewModeByFile>
  setFileContentState: Dispatch<SetStateAction<FileContentPanelState>>
  setDiffContents: Dispatch<SetStateAction<Record<string, DiffContent>>>
}

const externalEventGenerations = new WeakMap<Event, number>()
let externalEventGenerationCounter = 0

function getExternalEventGeneration(event: Event): number {
  const existing = externalEventGenerations.get(event)
  if (existing !== undefined) {
    return existing
  }
  const generation = ++externalEventGenerationCounter
  externalEventGenerations.set(event, generation)
  return generation
}

export function useEditorPanelExternalContentEvents({
  activeContentFileIdRef,
  fileContentStoreRef,
  fileReadGenerationRef,
  invalidateDiffContent,
  invalidateFileContent,
  isVisibleRef,
  loadDiffContent,
  loadFileContent,
  openFilesRef,
  editorViewModeRef,
  setFileContentState,
  setDiffContents
}: UseEditorPanelExternalContentEventsParams): void {
  useEffect(() => {
    const reloads = createEditorWatcherReloadCoalescer()
    // Recheck queued targets: skip closed tabs, invalidate hidden ones and mark newly dirty drafts as conflicting instead of reloading.
    const resolveReloadTarget = (fileId: string): OpenFile | 'stale' | null => {
      const file = openFilesRef.current.find((candidate) => candidate.id === fileId)
      if (!file) {
        return null
      }
      const state = useAppStore.getState()
      if (file.isDirty) {
        if (!hasRecentSelfWrite(file.filePath, file.runtimeEnvironmentId)) {
          markFileChangedOnDisk(useAppStore.getState(), file, {
            connectionId: getConnectionIdForFile(file.worktreeId, file.filePath) ?? undefined,
            origin: 'live'
          })
        }
        return 'stale'
      }
      // Why: a clean tab of a model another tab is editing shows that buffer; never reload it alone.
      if (isEditorModelDirty(state, file)) {
        return null
      }
      return isVisibleRef.current && file.id === activeContentFileIdRef.current ? file : 'stale'
    }
    const runDiffReload = async (fileId: string, eventGeneration: number): Promise<void> => {
      const target = resolveReloadTarget(fileId)
      if (target === 'stale') {
        invalidateDiffContent([fileId])
      } else if (target) {
        await loadDiffContent(target, { force: true, externalEventGeneration: eventGeneration })
      }
    }
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<EditorPathMutationTarget>).detail
      if (!detail) {
        return
      }
      const eventGeneration = getExternalEventGeneration(event)
      const invalidatedDiffFileIds: string[] = []
      const storeState = useAppStore.getState()
      const siblingIds = externalChangeRecordViewIds(storeState, openFilesRef.current, detail)
      for (const file of openFilesRef.current.filter((tab) => siblingIds.has(tab.id))) {
        // Preserve unsaved shared buffers, including clean sibling views; the conflict banner owns their resolution.
        if (
          file.isDirty ||
          (storeState.openFiles.some((tab) => tab.id === file.id) &&
            isEditorModelDirty(storeState, file))
        ) {
          continue
        }
        if (!isVisibleRef.current || file.id !== activeContentFileIdRef.current) {
          invalidatedDiffFileIds.push(file.id)
          continue
        }
        if (file.mode === 'edit' || file.mode === 'markdown-preview') {
          if (editorViewModeRef.current[file.id] === 'changes') {
            reloads.run(`diff:${file.id}`, () => runDiffReload(file.id, eventGeneration))
          } else {
            invalidatedDiffFileIds.push(file.id)
          }
        } else if (isReloadableSingleFileDiffTab(file)) {
          reloads.run(`diff:${file.id}`, () => runDiffReload(file.id, eventGeneration))
        }
      }
      if (invalidatedDiffFileIds.length > 0) {
        invalidateDiffContent(invalidatedDiffFileIds)
      }
    }
    const onTextReload = (event: Event): void => {
      const detail = (event as CustomEvent<EditorExternalTextReloadDetail>).detail
      if (!detail) {
        return
      }
      const liveRecord = useAppStore.getState().editorBuffers[detail.recordId]
      if (!liveRecord || liveRecord.isDirty || detail.diskOrder < liveRecord.diskOrder) {
        return
      }
      const panelFiles = openFileIndex(openFilesRef.current)
      const hiddenIds: string[] = []
      for (const viewId of detail.viewIds) {
        const file = panelFiles.get(viewId)
        if (!file || (file.mode !== 'edit' && file.mode !== 'markdown-preview')) {
          continue
        }
        if (isVisibleRef.current && viewId === activeContentFileIdRef.current) {
          detail.collectLoad(
            loadFileContent(file.filePath, file.id, file.worktreeId, file.relativePath, {
              force: true,
              externalEventGeneration: detail.eventGeneration
            })
          )
        } else if (
          !fileContentStoreRef?.current ||
          Object.hasOwn(fileContentStoreRef.current.state.byId, viewId) ||
          fileReadGenerationRef?.current[viewId] !== undefined
        ) {
          hiddenIds.push(viewId)
        }
      }
      if (hiddenIds.length > 0) {
        invalidateFileContent(hiddenIds, detail.diskOrder)
      }
    }
    const listeners: [string, EventListener][] = [
      [ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, handler as EventListener],
      [ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT, onTextReload as EventListener]
    ]
    listeners.forEach(([name, fn]) => window.addEventListener(name, fn))
    return () => {
      reloads.dispose()
      listeners.forEach(([name, fn]) => window.removeEventListener(name, fn))
    }
  }, [
    activeContentFileIdRef,
    editorViewModeRef,
    fileContentStoreRef,
    fileReadGenerationRef,
    invalidateDiffContent,
    invalidateFileContent,
    isVisibleRef,
    loadDiffContent,
    loadFileContent,
    openFilesRef
  ])

  useEffect(() => {
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<EditorFileSavedDetail>).detail
      if (!detail) {
        return
      }
      const file = openFilesRef.current.find((openFile) => openFile.id === detail.fileId)
      const recordViewIds = detail.recordViewIds ?? [detail.fileId]
      const sources = new Set<string | undefined>([detail.fileId, ...recordViewIds])
      const previewTabIds = openFilesRef.current
        .filter((f) => f.mode === 'markdown-preview' && sources.has(f.markdownPreviewSourceFileId))
        .map((f) => f.id)
      const directIds = [
        ...(file && (file.mode === 'edit' || file.mode === 'markdown-preview') ? [file.id] : []),
        ...previewTabIds
      ]
      setFileContentState((prev) =>
        applySavedEditorTextToState(
          prev,
          recordViewIds,
          directIds,
          detail.content,
          detail.diskOrder
        )
      )
      if (!file || file.mode === 'edit' || file.mode === 'markdown-preview') {
        return
      }
      setDiffContents((prev) => {
        const existing = prev[file.id]
        if (!existing || existing.kind !== 'text') {
          return prev
        }
        return { ...prev, [file.id]: { ...existing, modifiedContent: detail.content } }
      })
    }
    const onCacheStale = (event: Event): void => {
      if (event instanceof CustomEvent && typeof event.detail?.fileId === 'string') {
        const fileId: string = event.detail.fileId
        setFileContentState((prev) =>
          applyStaleSiblingToState(prev, fileId, event.detail.savedContent, event.detail.diskOrder)
        )
        // Why: the visible tab has no other trigger to reload; hidden tabs load lazily on reveal.
        const file = openFilesRef.current.find((candidate) => candidate.id === fileId)
        if (file && isVisibleRef.current && fileId === activeContentFileIdRef.current) {
          void loadFileContent(file.filePath, file.id, file.worktreeId, file.relativePath, {
            force: true
          })
        }
      }
    }
    window.addEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, handler)
    window.addEventListener(ORCA_EDITOR_FILE_CACHE_STALE_EVENT, onCacheStale)
    return () => {
      window.removeEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, handler)
      window.removeEventListener(ORCA_EDITOR_FILE_CACHE_STALE_EVENT, onCacheStale)
    }
  }, [
    activeContentFileIdRef,
    isVisibleRef,
    loadFileContent,
    openFilesRef,
    setDiffContents,
    setFileContentState
  ])
}

export function usePruneClosedEditorContent(
  openFiles: OpenFile[],
  fileLoadRetryAttemptsRef: MutableRefObject<Record<string, number>>,
  fileReadGenerationRef: MutableRefObject<Record<string, number>>,
  diffReadGenerationRef: MutableRefObject<Record<string, number>>,
  setFileContentState: Dispatch<SetStateAction<FileContentPanelState>>,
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
    for (const generations of [fileReadGenerationRef.current, diffReadGenerationRef.current]) {
      for (const fileId of Object.keys(generations)) {
        if (previousOpenFileIdsRef.current?.has(fileId) && !openIds.has(fileId)) {
          delete generations[fileId]
        }
      }
    }
    previousOpenFileIdsRef.current = openIds
    setFileContentState((prev) => pruneClosedFileContentState(prev, openIds))
    setDiffContents((prev) => pruneClosedRecordEntries(prev, openIds))
  }, [
    diffReadGenerationRef,
    fileLoadRetryAttemptsRef,
    fileReadGenerationRef,
    previousOpenFileIdsRef,
    openFiles,
    setDiffContents,
    setFileContentState
  ])
}
