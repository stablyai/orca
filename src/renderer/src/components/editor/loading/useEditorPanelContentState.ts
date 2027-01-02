import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { useAppStore } from '@/store/index'
import type {
  DiffContent,
  EditorPanelFileContentLoader,
  FileContent,
  OutstandingDiffRead,
  ReloadContentOptions
} from './editor-panel-content-types'
import {
  useEditorPanelExternalContentEvents,
  usePruneClosedEditorContent
} from '../external-changes/useEditorPanelExternalContentEvents'
import { useEditorPanelFileLoadRetry } from './useEditorPanelFileLoadRetry'
import { useRefusedContentReload } from './useRefusedContentReload'
import { useRefusedReadRepoll } from './useRefusedReadRepoll'
import { useReadOfChosenFile } from './useReadOfChosenFile'
import { updateStaleEditorText } from '../model-lifetime/buffer-text/editor-buffer-adapter'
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
  const [fileContents, setFileContents] = useState<Record<string, FileContent>>(() =>
    seedCachedFileContents(openFiles)
  )
  const [diffContents, setDiffContents] = useState<Record<string, DiffContent>>(() =>
    seedCachedDiffContents(openFiles)
  )
  // Why: a reopened file's reload starts in an effect, after children render the text it replaces.
  const fileReloadKey = activeFile?.fileContentReloadNonce
    ? JSON.stringify([activeFile.id, activeFile.filePath, activeFile.fileContentReloadNonce])
    : null
  const [superseded, setSuperseded] = useState<{ key: string | null; content?: FileContent }>({
    key: null
  })
  if (superseded.key !== fileReloadKey) {
    const reloads = activeFile && fileReloadKey !== null && !activeFile.isDirty
    setSuperseded({
      key: fileReloadKey,
      content: reloads ? fileContents[activeFile.id] : undefined
    })
  }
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

  const invalidateFileContent = useCallback((fileIds: string[]): void => {
    const uniqueIds = new Set(fileIds)
    for (const fileId of uniqueIds) {
      fileReadGenerationRef.current[fileId] = ++fileReadGenerationCounterRef.current
      delete fileLoadRetryAttemptsRef.current[fileId]
    }
    setFileContents((prev) => {
      const next = { ...prev }
      let changed = false
      for (const fileId of uniqueIds) {
        const existing = next[fileId]
        // Keep last-known text until lazy reload lands to avoid Loading flashes on reveal.
        if (existing && existing.isStale !== true) {
          next[fileId] = { ...existing, isStale: true }
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [])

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

  const invalidateContent = useCallback(
    (fileIds: string[]): void => {
      invalidateFileContent(fileIds)
      invalidateDiffContent(fileIds)
    },
    [invalidateDiffContent, invalidateFileContent]
  )

  const loadFileContentRef = useRef<EditorPanelFileContentLoader | null>(null)
  const loadFileContent = useEditorPanelFileContentLoader({
    fileLoadRetryAttemptsRef,
    fileReadGenerationCounterRef,
    fileReadGenerationRef,
    loadFileContentRef,
    openFilesRef,
    outstandingFileReadsRef,
    setFileContents
  })
  useLayoutEffect(() => {
    loadFileContentRef.current = loadFileContent
  }, [loadFileContent])

  const loadDiffContent = useEditorPanelDiffContentLoader({
    diffReadGenerationCounterRef,
    diffReadGenerationRef,
    outstandingDiffReadsRef,
    setDiffContents
  })

  // Route explicit reloads by mode so diff banners refresh diff bodies instead of plain-file caches.
  const reloadDiff = useCallback(
    (file: OpenFile, options?: ReloadContentOptions): void => {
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
    },
    [loadDiffContent]
  )
  const reloadContent = useCallback(
    (file: OpenFile, options?: ReloadContentOptions): void => {
      if (options?.retryChanges) {
        if (diffContentsRef.current[file.id]?.loadError) {
          reloadDiff(file, options)
        }
        return
      }
      if (file.mode === 'diff') {
        reloadDiff(file, options)
        return
      }
      // Why: the WSL retry may already have reloaded it when the host turned ready; a second read would flash.
      if (options?.onlyIfFailed && !fileContentsRef.current[file.id]?.loadError) {
        return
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
    [loadFileContent, reloadDiff]
  )

  useLocalLogTail({ openFiles, fileContents, setFileContents, reloadContent })

  const refusalsForgotten = useRefusedContentReload({
    fileLoadRetryAttemptsRef,
    setFileContents,
    setDiffContents
  })

  const tab = selectedConflictReviewFile ?? activeFile
  const liveTail = tab?.readOnly === true && tab.liveTail === true
  const usableContents =
    tab && !liveTail && fileContents[tab.id]?.contentByteLength !== undefined
      ? updateStaleEditorText(fileContents, tab.id)
      : fileContents
  useEditorPanelActiveTabContentLoad({
    liveTail,
    refusalsForgotten,
    activeFile,
    selectedConflictReviewFile,
    isVisible,
    isChangesMode,
    gitStatusEntries,
    fileContents: usableContents,
    diffContents,
    fileReadGenerationRef,
    outstandingFileReadsRef,
    diffReadGenerationRef,
    outstandingDiffReadsRef,
    loadFileContent,
    loadDiffContent
  })

  useEditorPanelFileLoadRetry({
    activeFile,
    isVisible,
    fileContents,
    fileLoadRetryAttemptsRef,
    loadFileContent,
    openFilesRef,
    setFileContents
  })

  useRefusedReadRepoll({
    shownFile: selectedConflictReviewFile ?? activeFile,
    isVisible,
    fileContents,
    diffContents,
    loadFileContent,
    loadDiffContent
  })

  useReadOfChosenFile({
    activeContentFileIdRef,
    diffContentsRef,
    fileContentsRef,
    fileReadGenerationRef,
    isVisibleRef,
    openFilesRef,
    outstandingFileReadsRef,
    reloadContent,
    reloadDiff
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
    invalidateContent,
    invalidateDiffContent,
    isVisibleRef,
    loadDiffContent,
    loadFileContent,
    openFilesRef,
    editorViewModeRef,
    setFileContents,
    setDiffContents
  })
  usePruneClosedEditorContent(
    openFiles,
    fileLoadRetryAttemptsRef,
    fileReadGenerationRef,
    diffReadGenerationRef,
    setFileContents,
    setDiffContents
  )

  const activeFileId = activeFile?.id
  const shownFileContents = useMemo(() => {
    const shown = activeFileId ? usableContents[activeFileId] : undefined
    return activeFileId && shown && shown === superseded.content && !shown.isStale
      ? { ...usableContents, [activeFileId]: { ...shown, isStale: true } }
      : usableContents
  }, [activeFileId, usableContents, superseded.content])

  return { fileContents: shownFileContents, diffContents, reloadContent }
}
