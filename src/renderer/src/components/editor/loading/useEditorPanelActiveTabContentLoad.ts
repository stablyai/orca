import { useEffect, useMemo, useRef, type MutableRefObject } from 'react'
import {
  conflictOverviewView,
  conflictOverviewViewsKey
} from '@/store/slices/editor/buffers/editor-buffer-conflict-overview'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { joinGitFilePath } from '@/lib/path'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type {
  DiffContent,
  FileContent,
  EditorPanelFileContentLoader,
  OutstandingDiffRead
} from './editor-panel-content-types'
import { takeRecentFilePickWake } from '@/lib/workspace/activation/workspace-switch-user-act'
import { hasLiveRead } from './live-content-read'
import { stampCleanTabDiskBaseline } from '../external-changes/editor-clean-tab-disk-baseline'
import { isReloadableSingleFileDiffTab } from './editor-panel-diff-reload'
import type { EditorPanelDiffContentLoader } from './useEditorPanelDiffContentLoader'
import { useQuickOpenHistoryVisit } from '../panel/use-quick-open-history-visit'
import { getGitDiffEncodingOptions, gitDiffEncodingKey } from '#shared/git/diff/git-diff-encoding'

// Only a tab the user opened or picked may start a stopped WSL distro. A tab restored at start, after
// a reload or by a reconnect, and re-runs from polls read without waking.
const ACTIVE_TAB_LOAD = { wakeWslDistro: true }

type GitStatusByWorktree = ReturnType<typeof useAppStore.getState>['gitStatusByWorktree']

type UseEditorPanelActiveTabContentLoadParams = {
  liveTail: boolean
  refusalsForgotten: number
  activeFile: OpenFile | null
  selectedConflictReviewFile: OpenFile | null
  isVisible: boolean
  isChangesMode: boolean
  gitStatusEntries: GitStatusByWorktree[string] | undefined
  fileContents: Record<string, FileContent>
  diffContents: Record<string, DiffContent>
  fileReadGenerationRef: MutableRefObject<Record<string, number>>
  outstandingFileReadsRef: MutableRefObject<Record<string, number>>
  diffReadGenerationRef: MutableRefObject<Record<string, number>>
  outstandingDiffReadsRef: MutableRefObject<Record<string, OutstandingDiffRead>>
  loadFileContent: EditorPanelFileContentLoader
  loadDiffContent: EditorPanelDiffContentLoader
}

export function useEditorPanelActiveTabContentLoad({
  liveTail,
  refusalsForgotten,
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
}: UseEditorPanelActiveTabContentLoadParams): void {
  useQuickOpenHistoryVisit(
    activeFile,
    activeFile ? fileContents[activeFile.id] : undefined,
    isVisible
  )
  // Why: an overview file's view can open, close, re-key or rejoin anywhere; reload under its new id.
  const overviewPaths = useMemo(
    () =>
      activeFile?.mode === 'conflict-review' && !selectedConflictReviewFile
        ? (activeFile.conflictReview?.entries ?? []).map((entry) =>
            joinGitFilePath(activeFile.filePath, entry.path)
          )
        : [],
    [activeFile, selectedConflictReviewFile]
  )
  const overviewWorktreeId = activeFile?.worktreeId ?? ''
  const overviewViewsKey = useAppStore((state) =>
    overviewPaths.length === 0
      ? ''
      : conflictOverviewViewsKey(state, overviewWorktreeId, overviewPaths)
  )
  // Why: any tab change drops the text of overview files that have no tab, so this must read it again.
  const overviewContents = overviewPaths.length === 0 ? null : fileContents
  const encodingKey = useAppStoreFields(['settings'], ({ settings }) =>
    gitDiffEncodingKey(
      getGitDiffEncodingOptions(settings?.diffFileEncoding, settings?.diffGuessFileEncoding)
    )
  )
  const selectedDiff = diffContents[selectedConflictReviewFile?.id ?? activeFile?.id ?? '']
  const hasSelectedDiff = selectedDiff !== undefined
  const needsFileRead = (fileId: string): boolean => {
    const cached = fileContents[fileId]
    return (
      (!cached || cached.isStale === true) &&
      !hasLiveRead(fileReadGenerationRef.current, outstandingFileReadsRef.current, fileId)
    )
  }
  const needsDiffRead = (fileId: string, isDirty: boolean | undefined): boolean => {
    const cached = diffContents[fileId]
    const needsEncodingReload =
      cached && !isDirty && !cached.loadError && cached.encodingKey !== encodingKey
    const pending = outstandingDiffReadsRef.current[fileId]
    const pendingCurrentEncoding =
      pending !== undefined &&
      pending.generation === diffReadGenerationRef.current[fileId] &&
      pending.encodingKey === encodingKey
    return Boolean(
      (!cached || cached.isStale === true || needsEncodingReload) && !pendingCurrentEncoding
    )
  }

  const wokenTabIdRef = useRef<string | null>(null)
  const tabsLastShownAsLogRef = useRef(new Set<string>())
  useEffect(() => {
    if (!isVisible) {
      return
    }
    const tabId = selectedConflictReviewFile?.id ?? activeFile?.id ?? null
    const shown = [selectedConflictReviewFile, activeFile].filter((file) => file !== null)
    const load =
      tabId !== wokenTabIdRef.current &&
      shown.some((file) => takeRecentFilePickWake(file.id, file.worktreeId))
        ? ACTIVE_TAB_LOAD
        : undefined
    wokenTabIdRef.current = tabId
    // Why: a read still running from the log view lacks the unfinished line, so it must not be awaited.
    const leavingLog = !liveTail && tabId !== null && tabsLastShownAsLogRef.current.delete(tabId)
    if (liveTail && tabId !== null) {
      tabsLastShownAsLogRef.current.add(tabId)
    }
    const readTab = (tab: OpenFile): void => {
      const shown = fileContents[tab.id]
      if (shown && tab.lastKnownDiskSignature === undefined) {
        // Shown text read before the tab existed can be edited at once, so its own version is the baseline.
        stampCleanTabDiskBaseline(tab.id, shown, shown.diskSignature)
      }
      void loadFileContent(tab.filePath, tab.id, tab.worktreeId, tab.relativePath, load)
    }
    if (activeFile?.mode === 'conflict-review' && !selectedConflictReviewFile) {
      const snapshotEntries = activeFile.conflictReview?.entries ?? []
      if (snapshotEntries.length === 0) {
        return
      }

      const snapshotPaths = new Set(snapshotEntries.map((entry) => entry.path))
      const liveEntries = gitStatusEntries ?? []
      for (const entry of liveEntries) {
        if (
          !snapshotPaths.has(entry.path) ||
          entry.conflictStatus !== 'unresolved' ||
          !entry.conflictKind ||
          entry.status === 'deleted'
        ) {
          continue
        }

        const absolutePath = joinGitFilePath(activeFile.filePath, entry.path)
        const view = conflictOverviewView(
          useAppStore.getState(),
          activeFile.worktreeId,
          absolutePath
        )
        // Why the view's own owner: another workspace's view must load as it would, never re-owned.
        // Text read for no tab is always marked stale; the overview needs only the first read.
        if (
          view ? needsFileRead(view.id) : !fileContents[absolutePath] && needsFileRead(absolutePath)
        ) {
          if (view) {
            readTab(view)
          } else {
            void loadFileContent(
              absolutePath,
              absolutePath,
              activeFile.worktreeId,
              entry.path,
              load
            )
          }
        }
      }
      return
    }

    const fileToLoad = selectedConflictReviewFile ?? activeFile
    if (!fileToLoad || (activeFile?.mode === 'conflict-review' && !selectedConflictReviewFile)) {
      return
    }
    if (fileToLoad.mode === 'edit' || fileToLoad.mode === 'markdown-preview') {
      if (fileToLoad.conflict?.kind === 'conflict-placeholder') {
        return
      }
      if (leavingLog || needsFileRead(fileToLoad.id)) {
        readTab(fileToLoad)
      }
      if (isChangesMode && needsDiffRead(fileToLoad.id, fileToLoad.isDirty)) {
        void loadDiffContent(fileToLoad, load)
      }
    } else if (
      isReloadableSingleFileDiffTab(fileToLoad) &&
      needsDiffRead(fileToLoad.id, fileToLoad.isDirty)
    ) {
      void loadDiffContent(fileToLoad, load)
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [
    liveTail,
    activeFile?.id,
    activeFile?.mode,
    activeFile?.isDirty,
    activeFile?.conflictReview?.selectedFileId,
    activeFile?.conflictReview?.snapshotTimestamp,
    selectedConflictReviewFile?.id,
    isChangesMode,
    isVisible,
    gitStatusEntries,
    encodingKey,
    overviewViewsKey,
    overviewContents,
    selectedDiff?.encodingKey,
    hasSelectedDiff,
    refusalsForgotten
  ])
}
