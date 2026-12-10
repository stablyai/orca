import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { registerOrcaProfileActionHandlers } from './orca-profile-action-handlers'

const { quitProcess, transferOrcaProfileProject, pendingMove } = vi.hoisted(() => ({
  quitProcess: vi.fn(),
  transferOrcaProfileProject: vi.fn(),
  pendingMove: { value: false }
}))

vi.mock('electron', () => ({ app: {}, ipcMain: { handle: vi.fn() } }))
vi.mock('../../orca-profiles/profile-index-store', () => ({
  getOrcaProfileListState: () => ({ activeProfileId: 'current', profiles: [] }),
  setActiveOrcaProfile: () => {}
}))
vi.mock('../../orca-profiles/managed-policy/managed-policy-state', () => ({
  isSignInRequiredByManagedPolicy: () => false
}))
vi.mock('../../orca-profiles/storage/profile-persistence-deadline', () => ({
  flushActiveProfileBeforeRelaunch: async () => {},
  flushActiveProfileBeforeFileMutation: async () => ({ resume: async () => {} })
}))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => '/user-data',
  hasOrcaProfileStateDatabase: () => true
}))
vi.mock('../../orca-profiles/project-transfer/profile-project-move-intent', () => ({}))
vi.mock('../../orca-profiles/project-transfer/profile-project-move-record', () => ({
  profileHasPendingProjectMove: () => pendingMove.value
}))
vi.mock('../../orca-profiles/project-transfer/profile-project-transfer', () => ({
  transferOrcaProfileProject
}))
vi.mock('../../startup/quit/app-relaunch', () => ({
  relaunchApp: () => {
    throw new TypeError('relaunch unavailable')
  }
}))
vi.mock('../../startup/quit/process-quit-request', () => ({ quitProcess }))

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

const moveArgs = {
  sourceProfileId: 'current',
  targetProfileId: 'next',
  repoId: 'repo',
  mode: 'move'
}

function registerHandlers(): { handlers: Map<string, Handler>; event: IpcMainInvokeEvent } {
  const handlers = new Map<string, Handler>()
  const registrar: IpcHandleRegistrar = {
    handle: (channel, handler) => {
      handlers.set(channel, handler)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only hand the store to mocked flushes.
  registerOrcaProfileActionHandlers({} as Store, {} as OrcaAccountService, {}, registrar)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only read sender.isDestroyed and sender.send.
  const event = {
    sender: { isDestroyed: () => false, send: vi.fn() }
  } as unknown as IpcMainInvokeEvent
  return { handlers, event }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  quitProcess.mockReset()
  pendingMove.value = false
})

afterEach(() => {
  vi.useRealTimers()
})

it('reports a committed profile switch whose relaunch fails and still quits', async () => {
  const { handlers, event } = registerHandlers()

  await expect(handlers.get('orcaProfiles:switch')!(event, { profileId: 'next' })).resolves.toEqual(
    {
      status: 'relaunch-failed'
    }
  )
  expect(event.sender.send).toHaveBeenCalledExactlyOnceWith('app:restart-committed')
  await vi.advanceTimersByTimeAsync(150)
  expect(quitProcess).toHaveBeenCalledOnce()
})

it('reports a committed active project move whose relaunch fails and still quits', async () => {
  transferOrcaProfileProject.mockReturnValueOnce({ status: 'transferred', mode: 'move' })
  const { handlers, event } = registerHandlers()

  await expect(handlers.get('orcaProfiles:transferProject')!(event, moveArgs)).resolves.toEqual({
    status: 'transferred',
    mode: 'move',
    appExit: 'relaunch-failed'
  })
  await vi.advanceTimersByTimeAsync(150)
  expect(quitProcess).toHaveBeenCalledOnce()
})

it('keeps the transfer error when recovery cannot register a relaunch', async () => {
  transferOrcaProfileProject.mockImplementationOnce(() => {
    pendingMove.value = true
    throw new Error('transfer_failed')
  })
  const { handlers, event } = registerHandlers()

  await expect(handlers.get('orcaProfiles:transferProject')!(event, moveArgs)).rejects.toThrow(
    'transfer_failed'
  )
  await vi.advanceTimersByTimeAsync(150)
  expect(quitProcess).toHaveBeenCalledOnce()
})
