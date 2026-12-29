import { afterEach, expect, it, vi } from 'vitest'
import { requestLazyChunkRecoveryReload } from '@/app-shell/startup/lazy-chunk-recovery-reload'
import { __clearSelfWriteRegistryForTests } from '@/lib/editor/external-changes/editor-self-write-registry'
import type * as MutationClient from '@/runtime/files/mutations/runtime-file-mutation-client'
import { createRuntimeEnvironmentSshSlice } from '@/store/slices/ssh/runtime-environment-ssh'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { ORCA_EDITOR_SAVE_AND_CLOSE_EVENT } from '@/lib/editor/autosave/editor-autosave'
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

it('keeps the file open when a cancelled Save and Close writes after cancellation', async () => {
  const path = '/repo/file.ts'
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [path]: 'before' }))
  const store = createEditorStore()
  store.getState().openFile({
    filePath: path,
    relativePath: 'file.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    mode: 'edit'
  })
  store.setState({ activeWorktreeId: null })
  const { id } = store.getState().openFiles[0]
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  disk.fs.writeFile.mockImplementationOnce(async () => {
    started.resolve()
    await release.promise
    disk.files.set(path, 'edited')
    return { ok: true }
  })
  const detach = attachEditorAutosaveController(withLoadedBaselines(store, disk))
  let current = true
  let result: string | undefined
  try {
    store.getState().setEditorDraft(id, 'edited')
    store.getState().markFileDirty(id, true)
    window.dispatchEvent(
      new CustomEvent(ORCA_EDITOR_SAVE_AND_CLOSE_EVENT, {
        detail: {
          fileId: id,
          isCurrent: () => current,
          onNotClosed: (reason: string) => {
            result = reason
          }
        }
      })
    )
    await started.promise
    current = false
    release.resolve()
    await vi.waitFor(() => expect(store.getState().editorDrafts[id]).toBeUndefined())
    expect(result).toBe('not-saved')
    expect(disk.files.get(path)).toBe('edited')
    expect(store.getState().openFiles.map((file) => file.id)).toEqual([id])
  } finally {
    release.resolve()
    detach()
  }
})
