import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store/index'
import { invalidateEditorBufferRecordForFile } from '@/store/slices/editor/buffers/editor-buffer-record'
import type {
  DiffContent,
  FileContent,
  FileContentPanelState,
  OutstandingDiffRead,
  ReloadContentOptions
} from './editor-panel-content-types'
import { markFileContentsStaleAtOrder } from '../model-lifetime/buffer-text/editor-buffer-adapter'
import {
  useEditorPanelExternalContentEvents,
  usePruneClosedEditorContent
} from '../external-changes/useEditorPanelExternalContentEvents'
import { useEditorPanelFileLoadRetry } from './useEditorPanelFileLoadRetry'
import { useLocalLogTail } from './log-tail/useLocalLogTail'
import { useEditorPanelFileContentLoader } from './useEditorPanelFileContentLoader'
import { useEditorPanelDiffContentLoader } from './useEditorPanelDiffContentLoader'
import { useEditorPanelActiveTabContentLoad } from './useEditorPanelActiveTabContentLoad'
import { useEditorPanelContentReloadTriggers } from './useEditorPanelContentReloadTriggers'
import {
  seedCachedDiffContents,
  seedCachedFileContents,
  syncEditorPanelContentCache
} from './editor-panel-content-cache'

type GitStatusByWorktree = ReturnType<typeof useAppStore.getState>['gitStatusByWorktree']
type EditorViewModeByFile = ReturnType<typeof useAppStore.getState>['editorViewMode']

type UseEditorPanelContentStateParams = {
  activeFile: OpenFile | null
  isVisible?: boolean
  isChangesMode: boolean
  openFiles: OpenFile[]
  gitStatusEntries: GitStatusByWorktree[string] | undefined
  editorViewMode: EditorViewModeByFile
}

type UseEditorPanelContentStateResult = {
  fileContents: Record<string, FileContent>
  diffContents: Record<string, DiffContent>
  reloadContent: (file: OpenFile, options?: ReloadContentOptions) => void
}

export function useEditorPanelContentState({
  activeFile,
  isVisible = true,
  isChangesMode,
  openFiles,
  gitStatusEntries,
  editorViewMode
}: UseEditorPanelContentStateParams): UseEditorPanelContentStateResult {
  const [fileContentState, setFileContentState] = useState<FileContentPanelState>(() => {
    const byId = seedCachedFileContents(openFiles)
    const orderById: Record<string, number> = {}
    for (const id of Object.keys(byId)) {
      orderById[id] = 0
    }
    return { byId, orderById }
  })
  const fileContents = fileContentState.byId
  const [diffContents, setDiffContents] = useState<Record<string, DiffContent>>(() =>
    seedCachedDiffContents(openFiles)
  )
  const diffContentsRef = useRef(diffContents)
  const fileContentsRef = useRef(fileContents)
  const fileLoadRetryAttemptsRef = useRef<Record<string, number>>({})
  // Generation fences keep slow superseded reads from overwriting newer content.
  const fileReadGenerationRef = useRef<Record<string, number>>({})
  const diffReadGenerationRef = useRef<Record<string, number>>({})
  const fileReadGenerationCounterRef = useRef(0)
  const diffReadGenerationCounterRef = useRef(0)
  const outstandingFileReadsRef = useRef<Record<string, number>>({})
  const outstandingDiffReadsRef = useRef<Record<string, OutstandingDiffRead>>({})
  const openFilesRef = useRef(openFiles)
  const editorViewModeRef = useRef(editorViewMode)
  const isVisibleRef = useRef(isVisible)
  const selectedConflictReviewFile =
    activeFile?.mode === 'conflict-review' && activeFile.conflictReview?.selectedFileId
      ? (openFiles.find((file) => file.id === activeFile.conflictReview?.selectedFileId) ?? null)
      : null
  const activeContentFileId = selectedConflictReviewFile?.id ?? activeFile?.id ?? null
  const activeContentFileIdRef = useRef(activeContentFileId)

  useLayoutEffect(() => {
    // Why: event-driven readers must only observe state from committed renders.
    diffContentsRef.current = diffContents
    fileContentsRef.current = fileContents
    openFilesRef.current = openFiles
    editorViewModeRef.current = editorViewMode
    isVisibleRef.current = isVisible
    activeContentFileIdRef.current = activeContentFileId
    syncEditorPanelContentCache(fileContents, diffContents, openFiles)
  }, [activeContentFileId, diffContents, editorViewMode, fileContents, isVisible, openFiles])

  const setFileContents = useCallback<Dispatch<SetStateAction<Record<string, FileContent>>>>(
    (update) => {
      setFileContentState((prev) => {
        const nextById = typeof update === 'function' ? update(prev.byId) : update
        if (nextById === prev.byId) {
          return prev
        }
        const nextOrderById: Record<string, number> = {}
        for (const id of Object.keys(nextById)) {
          nextOrderById[id] = prev.orderById[id] ?? 0
        }
        return { byId: nextById, orderById: nextOrderById }
      })
    },
    []
  )

  const invalidateFileContent = useCallback(
    (fileIds: string[], invalidationOrder?: number): void => {
      const uniqueIds = [...new Set(fileIds)]
      for (const fileId of uniqueIds) {
        fileReadGenerationRef.current[fileId] = ++fileReadGenerationCounterRef.current
        delete fileLoadRetryAttemptsRef.current[fileId]
      }
      setFileContentState((prev) =>
        markFileContentsStaleAtOrder(prev, uniqueIds, invalidationOrder)
      )
    },
    []
  )

  const invalidateDiffContent = useCallback((fileIds: string[]): void => {
    const uniqueIds = new Set(fileIds)
    for (const fileId of uniqueIds) {
      diffReadGenerationRef.current[fileId] = ++diffReadGenerationCounterRef.current
    }
    setDiffContents((prev) => {
      const next = { ...prev }
      let changed = false
      for (const fileId of uniqueIds) {
        const existing = next[fileId]
        // Keep the last-known diff until lazy reload lands to avoid Loading diff flashes on reveal.
        if (existing && existing.isStale !== true) {
          next[fileId] = { ...existing, isStale: true }
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [])

  const loadFileContent = useEditorPanelFileContentLoader({
    fileLoadRetryAttemptsRef,
    fileReadGenerationCounterRef,
    fileReadGenerationRef,
    openFilesRef,
    outstandingFileReadsRef,
    setFileContents
  })

  const loadDiffContent = useEditorPanelDiffContentLoader({
    diffReadGenerationCounterRef,
    diffReadGenerationRef,
    outstandingDiffReadsRef,
    setDiffContents
  })

  // Route explicit reloads by mode so diff banners refresh diff bodies instead of plain-file caches.
  const reloadContent = useCallback(
    (file: OpenFile, options?: ReloadContentOptions): void => {
      if (file.mode === 'diff') {
        setDiffContents((prev) => {
          if (!prev[file.id]) {
            return prev
          }
          const next = { ...prev }
          delete next[file.id]
          return next
        })
        void loadDiffContent(file, {
          force: true,
          ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
        })
        return
      }
      // Why: the WSL retry may already have reloaded it when the host turned ready; a second read would flash.
      if (options?.onlyIfFailed && !fileContentsRef.current[file.id]?.loadError) {
        return
      }
      if (!options?.alreadyInvalidated) {
        useAppStore.setState((s) => invalidateEditorBufferRecordForFile(s, file.id) ?? s)
      }
      delete fileLoadRetryAttemptsRef.current[file.id]
      setFileContents((prev) => {
        if (!prev[file.id]) {
          return prev
        }
        const next = { ...prev }
        delete next[file.id]
        return next
      })
      void loadFileContent(file.filePath, file.id, file.worktreeId, file.relativePath, {
        force: true,
        ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
      })
    },
    [loadDiffContent, loadFileContent, setFileContents]
  )

  useLocalLogTail({ openFiles, fileContents, setFileContents, reloadContent })

  useEditorPanelActiveTabContentLoad({
    activeFile,
    selectedConflictReviewFile,
    isVisible,
    isChangesMode,
    gitStatusEntries,
    fileContents,
    diffContents,
    fileReadGenerationRef,
    outstandingFileReadsRef,
    diffReadGenerationRef,
    outstandingDiffReadsRef,
    loadFileContent,
    loadDiffContent
  })

  useEditorPanelFileLoadRetry({
    activeFile: isVisible ? activeFile : null,
    fileContents,
    fileLoadRetryAttemptsRef,
    loadFileContent,
    openFilesRef,
    setFileContents
  })

  useEditorPanelContentReloadTriggers({
    activeFile,
    gitStatusEntries,
    isChangesMode,
    diffContentsRef,
    isVisibleRef,
    openFilesRef,
    invalidateDiffContent,
    invalidateFileContent,
    loadDiffContent,
    loadFileContent
  })

  useEditorPanelExternalContentEvents({
    activeContentFileIdRef,
    invalidateDiffContent,
    invalidateFileContent,
    isVisibleRef,
    loadDiffContent,
    loadFileContent,
    openFilesRef,
    editorViewModeRef,
    setFileContentState,
    setDiffContents
  })
  usePruneClosedEditorContent(
    openFiles,
    fileLoadRetryAttemptsRef,
    fileReadGenerationRef,
    diffReadGenerationRef,
    setFileContentState,
    setDiffContents
  )

  return { fileContents, diffContents, reloadContent }
}
