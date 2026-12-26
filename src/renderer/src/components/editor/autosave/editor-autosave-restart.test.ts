import { afterEach, expect, it, vi } from 'vitest'
import { requestLazyChunkRecoveryReload } from '@/app-shell/startup/lazy-chunk-recovery-reload'
import { __clearSelfWriteRegistryForTests } from '@/lib/editor/external-changes/editor-self-write-registry'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '../../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { attachEditorAutosaveController } from './editor-autosave-controller'
import {
  createEditorStore,
  createFakeEditorDisk,
  stubEditorWindowWithDisk,
  withLoadedBaselines
} from './editor-autosave-controller-test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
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
