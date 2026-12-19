import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  createEditorStore,
  withLoadedBaselines
} from '../../autosave/editor-autosave-controller-test-fixture'
import { editorAutoSaveDueRecords } from '../../autosave/editor-autosave-due-records'
import { createEditorSaveQueue } from './editor-save-queue'
import { GUARDED_PATH, openGuardedFile, stubGuardedDisk } from './editor-save-guarded-disk-fixture'
import { isAutosaveSuspendedForFile } from '../../autosave/editor-autosave'
import { __clearNonUtf8AutosavePausesForTests } from '../../autosave/editor-non-utf8-autosave-pause'

vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }))

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.mocked(toast.warning).mockClear()
  __clearNonUtf8AutosavePausesForTests()
})

it('autosaves an SSH file while the same local path is paused for non-UTF-8 text', async () => {
  const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]).toString('utf8')
  stubGuardedDisk({ [GUARDED_PATH]: latin1 })
  const store = createEditorStore()
  store.setState({
    sshConnectionStates: new Map([
      [
        'dev',
        {
          targetId: 'dev',
          status: 'connected',
          error: null,
          reconnectAttempt: 0,
          connectionGeneration: 1
        }
      ]
    ]),
    worktreesByRepo: {
      local: [makeWorktree({ id: 'wt-1', repoId: 'local', path: '/repo', hostId: 'local' })],
      remote: [makeWorktree({ id: 'wt-2', repoId: 'remote', path: '/repo', hostId: 'ssh:dev' })]
    }
  })
  openGuardedFile(store, { baseline: latin1, draft: `${latin1}!` })
  const queue = createEditorSaveQueue(store)
  try {
    const local = store.getState().openFiles[0]!
    expect(await queue.queueSave(local, `${latin1}!`, 'autosave')).toBe('failed')

    const remoteDisk = stubGuardedDisk({ [GUARDED_PATH]: '' })
    const remoteId = await store.getState().openFile({
      filePath: GUARDED_PATH,
      relativePath: 'file.ts',
      worktreeId: 'wt-2',
      language: 'typescript',
      mode: 'edit'
    })
    if (!remoteId) {
      throw new Error('Failed to open the SSH file')
    }
    withLoadedBaselines(store)
    store.getState().setEditorDraft(remoteId, 'remote edit')
    store.getState().markFileDirty(remoteId, true)

    const due = editorAutoSaveDueRecords(store.getState(), () => false)
    expect([...due.values()].map(({ draft }) => draft)).toEqual(['remote edit'])
    queue.syncAutoSave()
    await vi.runOnlyPendingTimersAsync()
    expect(remoteDisk.files.get(GUARDED_PATH)).toBe('remote edit')
    expect(isAutosaveSuspendedForFile(local)).toBe(true)
  } finally {
    queue.dispose()
  }
})

it('pauses autosave once for a non-UTF-8 file until a confirmed explicit save converts it', async () => {
  const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]).toString('utf8')
  const disk = stubGuardedDisk({ [GUARDED_PATH]: latin1 })
  const store = createEditorStore()
  openGuardedFile(store, { baseline: latin1, draft: `${latin1}!` })
  const queue = createEditorSaveQueue(store)
  try {
    const file = (): NonNullable<ReturnType<typeof store.getState>['openFiles'][0]> =>
      store.getState().openFiles[0]!
    expect(await queue.queueSave(file(), `${latin1}!`, 'autosave')).toBe('failed')
    expect(await queue.queueSave(file(), `${latin1}!`, 'autosave')).toBe('failed')
    expect(disk.writeFile).toHaveBeenCalledTimes(1)
    expect(toast.warning).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast.warning).mock.calls[0]?.[0]).toContain("isn't UTF-8 text")

    expect(await queue.queueSave(file(), `${latin1}!`, 'user')).toBe('not-utf8')
    expect(disk.files.get(GUARDED_PATH)).toBe(latin1)
    expect(await queue.queueSave(file(), `${latin1}!`, 'convert')).toBe('written')
    expect(disk.files.get(GUARDED_PATH)).toBe(`${latin1}!`)
    expect(isAutosaveSuspendedForFile(file())).toBe(false)
  } finally {
    queue.dispose()
  }
})
