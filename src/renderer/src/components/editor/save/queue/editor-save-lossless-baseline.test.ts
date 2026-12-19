import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { buildEditorSessionData } from '@/lib/workspace/persistence/workspace-session'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import {
  compareDiskWritePrecondition,
  type FileWriteDiskPrecondition
} from '../../../../../../shared/file-write/file-write-disk-precondition'
import {
  createEditorStore,
  withLoadedBaselines
} from '../../autosave/editor-autosave-controller-test-fixture'
import { attachEditorAutosaveController } from '../../autosave/editor-autosave-controller'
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
    expect(isAutosaveSuspendedForFile(local, store.getState())).toBe(true)
  } finally {
    queue.dispose()
  }
})

it('autosaves a restored inactive SSH draft before focus while the same local path stays paused', async () => {
  const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]).toString('utf8')
  const disks = {
    local: new Map([[GUARDED_PATH, latin1]]),
    dev: new Map([[GUARDED_PATH, '']])
  }
  const eventTarget = new EventTarget()
  vi.stubGlobal('window', {
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    dispatchEvent: eventTarget.dispatchEvent.bind(eventTarget),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    api: {
      fs: {
        writeFile: vi.fn(
          async ({
            filePath,
            content,
            connectionId,
            diskPrecondition
          }: {
            filePath: string
            content: string
            connectionId?: string
            diskPrecondition?: FileWriteDiskPrecondition
          }) => {
            const disk = connectionId === 'dev' ? disks.dev : disks.local
            if (diskPrecondition) {
              const diskConflict = compareDiskWritePrecondition(
                diskPrecondition,
                disk.get(filePath) ?? null,
                content
              )
              if (diskConflict === 'identical') {
                return { ok: true, unchanged: true }
              }
              if (diskConflict) {
                return { ok: false, diskConflict }
              }
            }
            disk.set(filePath, content)
            return { ok: true }
          }
        )
      }
    }
  })

  const sshState = {
    sshConnectionStates: new Map([
      [
        'dev',
        {
          targetId: 'dev',
          status: 'connected' as const,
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
  }

  const source = createEditorStore()
  source.setState(sshState)
  const sourceRemoteId = await source.getState().openFile({
    filePath: GUARDED_PATH,
    relativePath: 'file.ts',
    worktreeId: 'wt-2',
    language: 'typescript',
    mode: 'edit'
  })
  if (!sourceRemoteId) {
    throw new Error('Failed to open the source SSH file')
  }
  withLoadedBaselines(source)
  source.getState().setEditorDraft(sourceRemoteId, 'restored remote edit')
  source.getState().markFileDirty(sourceRemoteId, true)
  const session: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ...buildEditorSessionData(
      source.getState().openFiles,
      source.getState().editorDrafts,
      {},
      { 'wt-2': sourceRemoteId },
      { 'wt-2': 'editor' }
    )
  }

  const store = createEditorStore()
  store.setState(sshState)
  const detach = attachEditorAutosaveController(store)
  try {
    openGuardedFile(store, { baseline: latin1, draft: `${latin1}!` })
    await vi.runOnlyPendingTimersAsync()

    const local = store.getState().openFiles.find((file) => file.worktreeId === 'wt-1')!
    expect(isAutosaveSuspendedForFile(local, store.getState())).toBe(true)

    expect(session.openFilesByWorktree?.['wt-2']?.[0]?.externalSshTargetId).toBeUndefined()

    store.getState().hydrateEditorSession(session, {
      replaceWorkspaceKeys: ['wt-2'],
      additionalValidWorkspaceKeys: [worktreeWorkspaceKey('wt-2')],
      preserveActiveSelection: true
    })

    const restoredRemote = store.getState().openFiles.find((file) => file.worktreeId === 'wt-2')
    expect(restoredRemote).toBeDefined()
    expect(restoredRemote?.externalSshTargetId).toBeUndefined()
    expect(store.getState().activeWorktreeId).toBe('wt-1')

    const due = editorAutoSaveDueRecords(store.getState(), () => false)
    expect([...due.values()].map(({ draft }) => draft)).toEqual(['restored remote edit'])

    await vi.runOnlyPendingTimersAsync()
    expect(disks.dev.get(GUARDED_PATH)).toBe('restored remote edit')
    expect(disks.local.get(GUARDED_PATH)).toBe(latin1)
    expect(store.getState().activeWorktreeId).toBe('wt-1')
    expect(store.getState().openFiles.find((file) => file.id === restoredRemote?.id)?.isDirty).toBe(
      false
    )
    expect(isAutosaveSuspendedForFile(local, store.getState())).toBe(true)
  } finally {
    detach()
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
    expect(isAutosaveSuspendedForFile(file(), store.getState())).toBe(false)
  } finally {
    queue.dispose()
  }
})
