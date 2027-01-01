import { afterEach, expect, it, vi } from 'vitest'
import { requestLazyChunkRecoveryReload } from '@/app-shell/startup/lazy-chunk-recovery-reload'
import { __clearSelfWriteRegistryForTests } from '@/lib/editor/external-changes/editor-self-write-registry'
import type * as MutationClient from '@/runtime/files/mutations/runtime-file-mutation-client'
import {
  registerEditorFrameFlush,
  registerPendingEditorFlush
} from '@/store/slices/editor/buffers/editor-pending-flush'
import { createRuntimeEnvironmentSshSlice } from '@/store/slices/ssh/runtime-environment-ssh'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { prepareRendererForAppRestart } from '#shared/app-lifecycle/shutdown/renderer-restart-preparation'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { attachEditorAutosaveController } from './editor-autosave-controller'
import {
  createEditorStore,
  createFakeEditorDisk,
  stubEditorWindowWithDisk,
  withLoadedBaselines
} from './editor-autosave-controller-test-fixture'

const server = vi.hoisted(() => ({ reachable: true, files: new Map<string, string>() }))
vi.mock('@/runtime/files/mutations/runtime-file-mutation-client', async (importOriginal) => {
  const actual = await importOriginal<typeof MutationClient>()
  return {
    ...actual,
    writeRuntimeFile: async (...args: Parameters<typeof actual.writeRuntimeFile>) => {
      const [context, filePath, content, , , beforeSend] = args
      if (context.target.kind !== 'environment') {
        return actual.writeRuntimeFile(...args)
      }
      beforeSend?.()
      if (!server.reachable) {
        throw new Error('connection lost')
      }
      server.files.set(filePath, content)
      return { ok: true }
    }
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  server.reachable = true
  server.files.clear()
  __clearSelfWriteRegistryForTests()
})

it('autosaves an unstaged diff after it blocks a recovery reload', async () => {
  vi.useFakeTimers()
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ '/repo/file.ts': 'before' }))
  const store = createEditorStore()
  store.setState({ workspaceSessionReady: true, hydrationSucceeded: true })
  store.getState().openDiff('wt-1', '/repo/file.ts', 'file.ts', 'typescript', false)
  const file = store.getState().openFiles[0]
  const detach = attachEditorAutosaveController(withLoadedBaselines(store, disk))
  try {
    store.getState().setEditorDraft(file.id, 'edited')
    store.getState().markFileDirty(file.id, true)

    expect(await requestLazyChunkRecoveryReload(window)).toBe('checkpoint-refused')
    await vi.runAllTimersAsync()
    expect(disk.files.get('/repo/file.ts')).toBe('edited')
    expect(store.getState().openFiles[0].isDirty).toBe(false)
  } finally {
    detach()
  }
})

/** Chromium clones an event's detail between the preload and the page; one holding a function arrives as null. */
function windowSeenFromPreload(): EventTarget {
  return {
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: (event) => {
      if (event instanceof CustomEvent) {
        let detail: unknown
        try {
          detail = structuredClone(event.detail)
        } catch {
          detail = null
        }
        return window.dispatchEvent(new CustomEvent(event.type, { detail }))
      }
      return window.dispatchEvent(event)
    }
  }
}

it('has the text an editor still held when the restart checkpoint is taken', async () => {
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ '/repo/note.md': 'before' }))
  const store = createEditorStore()
  store.getState().openFile({
    filePath: '/repo/note.md',
    relativePath: 'note.md',
    worktreeId: 'wt-1',
    language: 'markdown',
    mode: 'edit'
  })
  const file = store.getState().openFiles[0]
  const detach = attachEditorAutosaveController(withLoadedBaselines(store, disk))
  const unregister = registerPendingEditorFlush(file.id, () =>
    store.getState().setEditorDraft(file.id, 'just typed')
  )
  const unregisterIdlePane = registerPendingEditorFlush(file.id, () => {})
  const closeTableCell = vi.fn()
  const unregisterCell = registerPendingEditorFlush(file.id, closeTableCell, () => true)
  let saved: string | undefined
  window.addEventListener('beforeunload', () => {
    saved = store.getState().editorDrafts[file.id]
  })
  try {
    await prepareRendererForAppRestart(windowSeenFromPreload(), {
      startedEventName: 'started',
      abortedEventName: 'aborted',
      awaitCheckpoint: () => Promise.resolve()
    })
    expect(saved).toBe('just typed')
    expect(closeTableCell).not.toHaveBeenCalled()
    expect(disk.files.get('/repo/note.md')).toBe('before')
  } finally {
    unregisterCell()
    unregisterIdlePane()
    unregister()
    detach()
  }
})

it('refuses a recovery reload when a plugin editor rejects its edits', async () => {
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ '/repo/note.txt': 'before' }))
  const store = createEditorStore()
  store.getState().openFile({
    filePath: '/repo/note.txt',
    relativePath: 'note.txt',
    worktreeId: 'wt-1',
    language: 'plaintext',
    mode: 'edit'
  })
  const detach = attachEditorAutosaveController(withLoadedBaselines(store, disk))
  // A refused edit is gone after the first request, so a second one succeeds.
  const flush = vi.fn().mockResolvedValue(true).mockResolvedValueOnce(false)
  const unregister = registerEditorFrameFlush(store.getState().openFiles[0].id, flush)
  try {
    expect(await requestLazyChunkRecoveryReload(window)).toBe('checkpoint-refused')
  } finally {
    unregister()
    detach()
  }
})

it.each([
  { lost: 'before the save was sent', waitsForSave: false },
  { lost: 'while the save was sent', waitsForSave: true }
])(
  'autosaves an edit once its server is back, when it was lost $lost',
  async ({ waitsForSave }) => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ '/repo/file.ts': 'before' }))
    const store = createEditorStore()
    store.setState({
      ...createRuntimeEnvironmentSshSlice(store.setState, store.getState, store),
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo', hostId: 'runtime:box' })
        ]
      }
    })
    store.getState().openFile({
      filePath: '/repo/file.ts',
      relativePath: 'file.ts',
      worktreeId: 'wt-1',
      runtimeEnvironmentId: 'box',
      language: 'typescript',
      mode: 'edit'
    })
    const file = store.getState().openFiles[0]
    const detach = attachEditorAutosaveController(withLoadedBaselines(store, disk))
    try {
      store.getState().setEditorDraft(file.id, 'edited')
      store.getState().markFileDirty(file.id, true)
      server.reachable = false
      if (waitsForSave) {
        await vi.runAllTimersAsync()
      }
      server.reachable = true
      store.getState().markEnvironmentSshStateStale('box')
      await vi.runAllTimersAsync()
      expect(server.files.get('/repo/file.ts')).toBe('edited')
      expect(store.getState().openFiles[0].isDirty).toBe(false)
    } finally {
      detach()
    }
  }
)

it('does not reload Orca Web over unsaved text, which its saved session cannot hold', async () => {
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ '/repo/file.ts': 'before' }))
  const reload = vi.fn(() => window.dispatchEvent(new Event(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT)))
  Object.assign(window, { location: { pathname: '/web-index.html', reload } })
  const store = createEditorStore()
  store.setState({ workspaceSessionReady: true, hydrationSucceeded: true })
  store.getState().openFile({
    filePath: '/repo/file.ts',
    relativePath: 'file.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    mode: 'edit'
  })
  const file = store.getState().openFiles[0]
  const detach = attachEditorAutosaveController(withLoadedBaselines(store, disk))
  try {
    store.getState().setEditorDraft(file.id, 'edited')
    store.getState().markFileDirty(file.id, true)

    expect(await requestLazyChunkRecoveryReload(window)).toBe('checkpoint-refused')
    expect(reload).not.toHaveBeenCalled()
  } finally {
    detach()
  }
})
