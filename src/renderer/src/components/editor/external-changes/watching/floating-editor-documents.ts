import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { FILE_LOAD_RETRY_DELAYS_MS } from '../../loading/editor-panel-content-types'
import { isFileTooLargeToReadError } from '../../../../../../shared/file-write/file-write-disk-precondition'
import { isUncHostAccessCancelledError } from '../../../../../../shared/file-access/local-file-access'
import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'
import { dirname } from '@/lib/path'
import { isMarkdownExtension } from '../../../../../../shared/file-listing/file-document'
import { MAX_FLOATING_DOCUMENTS } from '../../../../../../shared/file-watch/runtime-file-watch-limits'
import { noteEditorConflictReport } from '../editor-conflict-report-count'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorTabFileAccess } from '@/lib/files/access/local-file-access'
import { isLocalExecutionHost } from '../../../../../../shared/execution-host/execution-host'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { WATCH_BATCH_INTERVAL_MS } from '../../../../../../shared/file-watch/filesystem-watch-batch-window'
import {
  ORCA_EDITOR_FILE_SAVED_EVENT,
  notifyEditorExternalFileChange
} from '../../autosave/editor-autosave'
import { createEditorWatcherReloadCoalescer } from '../editor-watcher-reload-coalescer'
import { clearSelfWrite, getRecentSelfWrite } from '../editor-self-write-registry'
import { markFileChangedOnDisk } from '../editor-changed-on-disk-mark'

function localTab(file: OpenFile): boolean {
  const hostId = file.operationProvenance?.generation.route.executionHostId
  return (
    file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID &&
    isMarkdownExtension(file.filePath.slice(file.filePath.lastIndexOf('.'))) &&
    (file.mode === 'edit' || file.mode === 'markdown-preview') &&
    (hostId === undefined || isLocalExecutionHost(hostId)) &&
    !file.runtimeEnvironmentId &&
    !file.externalSshTargetId &&
    !file.terminalArtifactGrantId &&
    !file.mirroredFromRuntimeSession &&
    !file.liveTail &&
    editorTabFileAccess(useAppStore.getState(), file)?.kind === 'user-file'
  )
}

async function reconcile(
  path: string,
  current: () => boolean,
  retry: (reason: 'read' | 'baseline') => void
): Promise<void> {
  const tabs = useAppStore
    .getState()
    .openFiles.filter((file) => file.filePath === path && localTab(file))
  if (!tabs.length) {
    return
  }
  const args = { filePath: path, access: editorTabFileAccess(useAppStore.getState(), tabs[0]) }
  const priorWrite = getRecentSelfWrite(path, null)
  const result = await window.api.fs.readFile(args).catch(async (error: unknown) => {
    if (!current() || isUncHostAccessCancelledError(error) || isFileTooLargeToReadError(error)) {
      return undefined
    }
    if (await window.api.fs.pathExists(args).catch(() => true)) {
      if (current()) {
        retry('read')
      }
      return undefined
    }
    return null
  })
  if (result === undefined || !current()) {
    return
  }
  const state = useAppStore.getState()
  const self = getRecentSelfWrite(path, null)
  const unchanged = result && !result.isBinary && self?.content === result.content
  // If an agent changes A to B then back to A, the second change is no longer our save echo.
  if (self && priorWrite?.content === self.content && !unchanged) {
    clearSelfWrite(path, null)
  }
  const signature =
    result && !result.isBinary ? getDiskBaselineSignature(result.content) : undefined
  let reload = false
  for (const before of tabs) {
    const file = state.openFiles.find((f) => f.id === before.id)
    if (!file || file.filePath !== path || !localTab(file)) {
      continue
    }
    if (file.lastKnownDiskSignature !== before.lastKnownDiskSignature) {
      retry('baseline')
      return
    }
    if (!result) {
      if (file.mode === 'edit' && file.externalMutation !== 'renamed') {
        state.setExternalMutation(file.id, 'deleted')
      }
      continue
    }
    if (file.externalMutation === 'deleted' || file.externalMutation === 'renamed') {
      state.setExternalMutation(file.id, null)
    }
    if (unchanged || (signature !== undefined && signature === file.lastKnownDiskSignature)) {
      continue
    }
    if (file.isDirty) {
      if (file.externalMutation === 'changed') {
        noteEditorConflictReport(path)
      } else {
        markFileChangedOnDisk(state, file, { connectionId: undefined, origin: 'live' })
      }
    } else {
      reload = true
    }
  }
  if (reload) {
    notifyEditorExternalFileChange({
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      worktreePath: dirname(path),
      relativePath: path,
      runtimeEnvironmentId: null,
      indexedOpenFiles: {
        matches: (files) => files.filter((file) => file.filePath === path && localTab(file))
      }
    })
  }
}

export function watchFloatingEditorDocuments(): (() => void) | undefined {
  const { watchFloatingDocuments, onFloatingDocumentsChanged } = window.api.fs
  if (!watchFloatingDocuments || !onFloatingDocumentsChanged) {
    return undefined
  }
  const reads = createEditorWatcherReloadCoalescer()
  const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; attempt: number }>()
  const slots = new PrioritySemaphore(4)
  const generations = new Map<string, AbortController>()
  const dirtyReports = new Set<string>()
  let last: string[] = []
  const queue = (paths: string[], attempt = 0): void => {
    for (const path of paths) {
      if (!last.includes(path)) {
        continue
      }
      const previous = pending.get(path)
      if (previous?.attempt === 0) {
        continue
      }
      clearTimeout(previous?.timer)
      generations.get(path)?.abort()
      const ticket = new AbortController()
      generations.set(path, ticket)
      const current = (): boolean => !ticket.signal.aborted
      const timer = setTimeout(
        () => {
          pending.delete(path)
          reads.run(path, async () => {
            const release = await slots.acquire(0, ticket.signal)
            try {
              if (current()) {
                await reconcile(path, current, (reason) => {
                  if (reason === 'baseline' || attempt < FILE_LOAD_RETRY_DELAYS_MS.length) {
                    queue([path], reason === 'read' ? attempt + 1 : 0)
                  }
                })
              }
            } finally {
              release()
              if (current()) {
                generations.delete(path)
              }
            }
          })
        },
        FILE_LOAD_RETRY_DELAYS_MS[attempt - 1] ?? WATCH_BATCH_INTERVAL_MS
      )
      pending.set(path, { timer, attempt })
    }
  }
  const unsubscribe = onFloatingDocumentsChanged((paths) => {
    const touched = new Set(paths)
    for (const file of useAppStore.getState().openFiles) {
      if (
        file.isDirty &&
        touched.has(file.filePath) &&
        last.includes(file.filePath) &&
        localTab(file)
      ) {
        dirtyReports.add(file.filePath)
      }
    }
    queue(paths)
  })
  const onSaved = (event: Event): void => {
    if (!dirtyReports.size || !(event instanceof CustomEvent)) {
      return
    }
    const detail: unknown = event.detail
    if (
      !detail ||
      typeof detail !== 'object' ||
      !('fileId' in detail) ||
      typeof detail.fileId !== 'string'
    ) {
      return
    }
    const ids =
      'recordViewIds' in detail && Array.isArray(detail.recordViewIds) ? detail.recordViewIds : []
    const file = useAppStore
      .getState()
      .openFiles.find((f) => (detail.fileId === f.id || ids.includes(f.id)) && localTab(f))
    if (file && dirtyReports.delete(file.filePath)) {
      // A competing writer can land before the save clears the dirty state.
      queue([file.filePath])
    }
  }
  window.addEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, onSaved)
  const sync = (files: OpenFile[]): void => {
    const candidates = files.filter(localTab)
    const paths = [...new Set(candidates.map((file) => file.filePath))].sort()
    if (paths.length > MAX_FLOATING_DOCUMENTS) {
      const activeId = useAppStore.getState().activeFileIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
      const active = candidates.find((file) => file.id === activeId)?.filePath
      paths.length = MAX_FLOATING_DOCUMENTS
      if (active && !paths.includes(active)) {
        paths[paths.length - 1] = active
      }
    }
    if (paths.length === last.length && paths.every((p, i) => last[i] === p)) {
      return
    }
    for (const path of last) {
      if (!paths.includes(path)) {
        dirtyReports.delete(path)
        clearTimeout(pending.get(path)?.timer)
        pending.delete(path)
        generations.get(path)?.abort()
        generations.delete(path)
      }
    }
    last = paths
    void watchFloatingDocuments(paths).catch((error) =>
      console.warn('[floating-documents] watch failed', error)
    )
  }
  const poll = getRendererAppPlatform() === 'win32'
  const refresh = (): void => {
    const state = useAppStore.getState()
    if (!poll) {
      sync(state.openFiles)
      return
    }
    if (!state.floatingWorkspacePanelOpen || !getWindowParkVisible()) {
      sync([])
      return
    }
    // Poll visible splits only. Activating a background tab checks it immediately.
    const groups = state.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? []
    const tabs = state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? []
    const active = new Set(groups.map((group) => group.activeTabId))
    const visible = new Set(tabs.filter((tab) => active.has(tab.id)).map((tab) => tab.entityId))
    sync(state.openFiles.filter((file) => visible.has(file.id)))
  }
  refresh()
  const stop = poll
    ? subscribeAppStoreKeys(['openFiles', 'floatingWorkspacePanelOpen'], refresh)
    : subscribeAppStoreKeys(['openFiles', 'activeFileIdByWorktree'], refresh)
  const stopLayout = poll ? observeVisibleTabs(refresh) : undefined
  const stopVisibility = poll ? subscribeWindowParkVisibility(refresh) : undefined
  return () => {
    stop()
    stopLayout?.()
    stopVisibility?.()
    window.removeEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, onSaved)
    unsubscribe()
    sync([])
    for (const { timer } of pending.values()) {
      clearTimeout(timer)
    }
    generations.clear()
    reads.dispose()
  }
}

function observeVisibleTabs(refresh: () => void): () => void {
  const id = FLOATING_TERMINAL_WORKTREE_ID
  const initial = useAppStore.getState()
  let groups = initial.groupsByWorktree[id]
  let tabs = initial.unifiedTabsByWorktree[id]
  return subscribeAppStoreKeys(['groupsByWorktree', 'unifiedTabsByWorktree'], () => {
    const state = useAppStore.getState()
    if (groups === state.groupsByWorktree[id] && tabs === state.unifiedTabsByWorktree[id]) {
      return
    }
    groups = state.groupsByWorktree[id]
    tabs = state.unifiedTabsByWorktree[id]
    refresh()
  })
}
