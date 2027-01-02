import { afterEach, expect, it, vi } from 'vitest'
import { requestLazyChunkRecoveryReload } from '@/app-shell/startup/lazy-chunk-recovery-reload'
import { __clearSelfWriteRegistryForTests } from '@/lib/editor/external-changes/editor-self-write-registry'
import type * as MutationClient from '@/runtime/files/mutations/runtime-file-mutation-client'
import { createRuntimeEnvironmentSshSlice } from '@/store/slices/ssh/runtime-environment-ssh'
import { ORCA_EDITOR_REQUEST_FILE_CLOSE_EVENT } from '@/lib/editor/autosave/editor-autosave'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { prepareAndInvokeAppRestart } from '../../../../../preload/renderer/restart/renderer-restart-wiring'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { attachEditorAutosaveController } from './editor-autosave-controller'
import {
  bytesDocumentBoxes,
  bytesEditingViews
} from '@/store/slices/editor/buffers/editor-bytes-document-boxes'
import {
  holdEditorBytesEdits,
  loadEditorBytes,
  releaseEditorBytesEdits,
  setEditorBytesDraft
} from '../save/bytes/editor-bytes-documents'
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
  bytesDocumentBoxes.clear()
  bytesEditingViews.clear()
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

it('asks about an unstaged diff a restart would lose, and restarts when its text is not here', async () => {
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ '/repo/file.ts': 'before' }))
  const store = createEditorStore()
  store.setState({
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    settings: { ...store.getState().settings!, editorAutoSave: false }
  })
  store.getState().openDiff('wt-1', '/repo/file.ts', 'file.ts', 'typescript', false)
  const file = store.getState().openFiles[0]
  const detach = attachEditorAutosaveController(withLoadedBaselines(store, disk))
  // Context isolation hands the page a null `detail` when it holds functions.
  const preload = new EventTarget()
  preload.dispatchEvent = (event) =>
    window.dispatchEvent(event instanceof CustomEvent ? new CustomEvent(event.type) : event)
  const restarted = vi.fn(async () => {})
  const asked: string[] = []
  window.addEventListener(ORCA_EDITOR_REQUEST_FILE_CLOSE_EVENT, (event) => {
    if (event instanceof CustomEvent) {
      asked.push(event.detail.fileId)
    }
  })
  const restart = (): Promise<void> =>
    prepareAndInvokeAppRestart(preload, restarted, async () => {})
  try {
    store.getState().setEditorDraft(file.id, 'edited')
    store.getState().markFileDirty(file.id, true)

    await expect(restart()).rejects.toThrow('unsaved editor changes')
    expect(asked).toEqual([file.id])
    expect(restarted).not.toHaveBeenCalled()
    expect(store.getState().editorDrafts[file.id]).toBe('edited')

    // Still marked unsaved, as a tab mirrored from a paired host whose text is there.
    store.getState().clearEditorDraft(file.id)
    await restart()
    expect(asked).toEqual([file.id])
    expect(restarted).toHaveBeenCalledOnce()
  } finally {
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

it('asks about unsaved PDF and plugin bytes on restart, and ignores host-only or clean bytes', async () => {
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ '/repo/form.pdf': '' }))
  const store = createEditorStore()
  store.setState({
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    settings: { ...store.getState().settings!, editorAutoSave: false }
  })
  store.getState().openFile({
    filePath: '/repo/form.pdf',
    relativePath: 'form.pdf',
    worktreeId: 'wt-1',
    language: 'plaintext',
    mode: 'edit'
  })
  const file = store.getState().openFiles[0]
  const detach = attachEditorAutosaveController(withLoadedBaselines(store, disk))
  const preload = new EventTarget()
  preload.dispatchEvent = (event) =>
    window.dispatchEvent(event instanceof CustomEvent ? new CustomEvent(event.type) : event)
  const restarted = vi.fn(async () => {})
  const asked: string[] = []
  window.addEventListener(ORCA_EDITOR_REQUEST_FILE_CLOSE_EVENT, (event) => {
    if (event instanceof CustomEvent) {
      asked.push(event.detail.fileId)
    }
  })
  const restart = (): Promise<void> =>
    prepareAndInvokeAppRestart(preload, restarted, async () => {})
  const holder = Symbol('pdf-holder')
  try {
    // Clean tab and host-only dirty tab restart without asking.
    await restart()
    store.getState().markFileDirty(file.id, true)
    await restart()
    expect(asked).toEqual([])

    // Serialized bytes draft stops restart and asks.
    loadEditorBytes(file.id, { fileType: 'pdf', bytes: new Uint8Array([1]) }, 'base', undefined)
    setEditorBytesDraft(file.id, { fileType: 'pdf', bytes: new Uint8Array([2]) })
    await expect(restart()).rejects.toThrow('unsaved editor changes')
    expect(asked).toEqual([file.id])

    // Unserialized live holder also stops restart.
    bytesDocumentBoxes.clear()
    holdEditorBytesEdits(file.id, holder)
    await expect(restart()).rejects.toThrow('unsaved editor changes')
    expect(asked).toEqual([file.id, file.id])
    releaseEditorBytesEdits(file.id, holder)
  } finally {
    detach()
  }
})
