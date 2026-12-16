import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorTabFileAccess } from '@/lib/files/access/local-file-access'
import { isLocalExecutionHost } from '../../../../../../shared/execution-host/execution-host'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { WATCH_BATCH_INTERVAL_MS } from '../../../../../../shared/file-watch/filesystem-watch-batch-window'
import { notifyEditorExternalFileChange } from '../../autosave/editor-autosave'
import { createEditorWatcherReloadCoalescer } from '../editor-watcher-reload-coalescer'
import { clearSelfWrite, getRecentSelfWrite } from '../editor-self-write-registry'
import { markFileChangedOnDisk } from '../editor-changed-on-disk-mark'

function localTab(file: OpenFile): boolean {
  const hostId = file.operationProvenance?.generation.route.executionHostId
  return (
    file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID &&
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

async function reconcile(path: string, current: () => boolean): Promise<void> {
  const tabs = useAppStore
    .getState()
    .openFiles.filter((file) => file.filePath === path && localTab(file))
  if (!tabs.length) {
    return
  }
  const args = { filePath: path, access: editorTabFileAccess(useAppStore.getState(), tabs[0]) }
  const priorWrite = getRecentSelfWrite(path, null)
  const result = await window.api.fs.readFile(args).catch(async () => {
    if (await window.api.fs.pathExists(args).catch(() => true)) {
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
    if (
      !file ||
      file.filePath !== path ||
      !localTab(file) ||
      file.lastKnownDiskSignature !== before.lastKnownDiskSignature
    ) {
      continue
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
      if (file.externalMutation !== 'changed') {
        markFileChangedOnDisk(state, file, { connectionId: undefined, origin: 'live' })
      }
    } else {
      reload = true
    }
  }
  if (reload) {
    notifyEditorExternalFileChange({
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      worktreePath: '',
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
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  const generations = new Map<string, symbol>()
  const unsubscribe = onFloatingDocumentsChanged((paths) => {
    for (const path of paths) {
      generations.set(path, Symbol())
      if (pending.has(path)) {
        continue
      }
      pending.set(
        path,
        setTimeout(() => {
          pending.delete(path)
          reads.run(path, async () => {
            const ticket = generations.get(path)
            if (!ticket) {
              return
            }
            const current = (): boolean => generations.get(path) === ticket
            try {
              await reconcile(path, current)
            } finally {
              if (current()) {
                generations.delete(path)
              }
            }
          })
        }, WATCH_BATCH_INTERVAL_MS)
      )
    }
  })
  let last: string[] = []
  const sync = (files: OpenFile[]): void => {
    const paths = [...new Set(files.filter(localTab).map((file) => file.filePath))].sort()
    if (paths.length === last.length && paths.every((p, i) => last[i] === p)) {
      return
    }
    last = paths
    void watchFloatingDocuments(paths).catch((error) =>
      console.warn('[floating-documents] watch failed', error)
    )
  }
  sync(useAppStore.getState().openFiles)
  const stop = subscribeAppStoreKeys(['openFiles'], () => sync(useAppStore.getState().openFiles))
  return () => {
    stop()
    unsubscribe()
    sync([])
    for (const timer of pending.values()) {
      clearTimeout(timer)
    }
    generations.clear()
    reads.dispose()
  }
}
