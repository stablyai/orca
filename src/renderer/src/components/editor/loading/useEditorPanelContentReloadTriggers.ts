import { useEffect, useMemo, type MutableRefObject } from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { useAppStore } from '@/store/index'
import {
  nextEditorFileReadGeneration,
  type DiffContent,
  type EditorPanelFileContentLoader
} from './editor-panel-content-types'
import {
  isReloadableSingleFileDiffTab,
  shouldReloadDiffOnGitStatusChange
} from './editor-panel-diff-reload'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { listedPathSpelling } from '../../../../../shared/git/status/git-path-decoration'
import type { EditorPanelDiffContentLoader } from './useEditorPanelDiffContentLoader'

type GitStatusByWorktree = ReturnType<typeof useAppStore.getState>['gitStatusByWorktree']

type UseEditorPanelContentReloadTriggersParams = {
  activeFile: OpenFile | null
  gitStatusEntries: GitStatusByWorktree[string] | undefined
  isChangesMode: boolean
  diffContentsRef: MutableRefObject<Record<string, DiffContent>>
  isVisibleRef: MutableRefObject<boolean>
  openFilesRef: MutableRefObject<OpenFile[]>
  invalidateDiffContent: (fileIds: string[]) => void
  invalidateFileContent: (fileIds: string[], fenceGeneration?: number) => void
  loadDiffContent: EditorPanelDiffContentLoader
  loadFileContent: EditorPanelFileContentLoader
}

const MAX_RELOAD_NONCE_FENCES = 64
const reloadNonceFenceByFileId = new Map<string, { nonce: number; generation: number }>()

function getReloadNonceFenceGeneration(fileId: string, nonce: number): number {
  const existing = reloadNonceFenceByFileId.get(fileId)
  if (existing?.nonce === nonce) {
    return existing.generation
  }
  const generation = nextEditorFileReadGeneration()
  if (reloadNonceFenceByFileId.size >= MAX_RELOAD_NONCE_FENCES) {
    const oldest = reloadNonceFenceByFileId.keys().next().value
    if (oldest !== undefined) {
      reloadNonceFenceByFileId.delete(oldest)
    }
  }
  reloadNonceFenceByFileId.set(fileId, { nonce, generation })
  return generation
}

export function useEditorPanelContentReloadTriggers({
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
}: UseEditorPanelContentReloadTriggersParams): void {
  const changesStatusEntries = activeFile?.worktreeId ? gitStatusEntries : undefined
  const activeFileRelativePath = activeFile?.relativePath
  const activeFileWorktreeId = activeFile?.worktreeId ?? null
  const activeFilePath = activeFile?.filePath ?? null
  const activeFileGitStatusEntries = useMemo(() => {
    if (!activeFileRelativePath || !changesStatusEntries) {
      return undefined
    }
    const gitPath = listedPathSpelling(
      activeFileRelativePath,
      (spelling) => changesStatusEntries.some((entry) => entry.path === spelling),
      () => worktreeHostFoldsUnicodeSpellings(activeFileWorktreeId, activeFilePath)
    )
    return changesStatusEntries.filter((entry) => entry.path === gitPath)
  }, [activeFileRelativePath, activeFileWorktreeId, activeFilePath, changesStatusEntries])
  const activeFileGitStatusSignature = useMemo(() => {
    if (!activeFileGitStatusEntries) {
      return ''
    }
    return JSON.stringify(
      activeFileGitStatusEntries.map((entry) => ({
        area: entry.area,
        status: entry.status,
        oldPath: entry.oldPath,
        indexOid: entry.indexOid,
        conflictStatus: entry.conflictStatus
      }))
    )
  }, [activeFileGitStatusEntries])
  const activeFileShouldReloadOnGitStatusChange = useMemo(
    () =>
      activeFile
        ? shouldReloadDiffOnGitStatusChange(activeFile, activeFileGitStatusEntries)
        : false,
    [activeFile, activeFileGitStatusEntries]
  )
  useEffect(() => {
    if (!activeFile?.id) {
      return
    }
    const current = openFilesRef.current.find((f) => f.id === activeFile.id)
    if (!current) {
      return
    }
    if (!(isChangesMode || activeFileShouldReloadOnGitStatusChange)) {
      return
    }
    if (!isVisibleRef.current) {
      invalidateDiffContent([current.id])
      return
    }
    // Lazy loading already covers first-open/stale diffs; forcing here would duplicate the same RPC.
    const cachedDiff = diffContentsRef.current[current.id]
    if (!cachedDiff || cachedDiff.isStale === true) {
      return
    }
    void loadDiffContent(current, { force: true })
  }, [
    activeFileShouldReloadOnGitStatusChange,
    activeFileGitStatusSignature,
    isChangesMode,
    activeFile?.id,
    invalidateDiffContent,
    loadDiffContent,
    diffContentsRef,
    isVisibleRef,
    openFilesRef
  ])

  useEffect(() => {
    const nonce = activeFile?.diffContentReloadNonce
    if (!activeFile?.id || nonce === undefined || nonce === 0) {
      return
    }
    const current = openFilesRef.current.find((f) => f.id === activeFile.id)
    if (!current || !isReloadableSingleFileDiffTab(current)) {
      return
    }
    invalidateDiffContent([current.id])
    if (!isVisibleRef.current) {
      return
    }
    void loadDiffContent(current, { force: true })
  }, [
    activeFile?.diffContentReloadNonce,
    activeFile?.id,
    invalidateDiffContent,
    loadDiffContent,
    isVisibleRef,
    openFilesRef
  ])

  useEffect(() => {
    const nonce = activeFile?.fileContentReloadNonce
    if (!activeFile?.id || nonce === undefined || nonce === 0) {
      return
    }
    const current = openFilesRef.current.find((f) => f.id === activeFile.id)
    if (
      !current ||
      current.isDirty ||
      (current.mode !== 'edit' && current.mode !== 'markdown-preview')
    ) {
      return
    }
    invalidateFileContent([current.id], getReloadNonceFenceGeneration(current.id, nonce))
    if (!isVisibleRef.current) {
      return
    }
    void loadFileContent(current.filePath, current.id, current.worktreeId, current.relativePath, {
      force: true
    })
  }, [
    activeFile?.fileContentReloadNonce,
    activeFile?.filePath,
    activeFile?.id,
    invalidateFileContent,
    loadFileContent,
    isVisibleRef,
    openFilesRef
  ])
}
