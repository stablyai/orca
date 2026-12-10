import type { IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { registerOrcaProfileActionHandlers } from './orca-profile-action-handlers'

const { quitProcess } = vi.hoisted(() => ({ quitProcess: vi.fn() }))

vi.mock('electron', () => ({ app: {}, ipcMain: { handle: vi.fn() } }))
vi.mock('../../orca-profiles/profile-index-store', () => ({
  getOrcaProfileListState: () => ({ activeProfileId: 'current', profiles: [] }),
  setActiveOrcaProfile: () => {}
}))
vi.mock('../../orca-profiles/managed-policy/managed-policy-state', () => ({
  isSignInRequiredByManagedPolicy: () => false
}))
vi.mock('../../orca-profiles/storage/profile-persistence-deadline', () => ({
  flushActiveProfileBeforeRelaunch: async () => {}
}))
vi.mock('../../startup/quit/app-relaunch', () => ({
  relaunchApp: () => {
    throw new TypeError('relaunch unavailable')
  }
}))
vi.mock('../../startup/quit/process-quit-request', () => ({ quitProcess }))

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

it('rejects a profile switch whose relaunch fails but still quits the committed profile', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  try {
    const handlers = new Map<string, Handler>()
    const registrar: IpcHandleRegistrar = {
      handle: (channel, handler) => {
        handlers.set(channel, handler)
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch only hands the store to the mocked flush.
    registerOrcaProfileActionHandlers({} as Store, {} as OrcaAccountService, {}, registrar)
    const send = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only reads sender.isDestroyed and sender.send.
    const event = { sender: { isDestroyed: () => false, send } } as unknown as IpcMainInvokeEvent

    await expect(
      Promise.resolve(handlers.get('orcaProfiles:switch')!(event, { profileId: 'next' }))
    ).rejects.toThrow('relaunch unavailable')
    expect(send).toHaveBeenCalledExactlyOnceWith('app:restart-committed')
    await vi.advanceTimersByTimeAsync(150)
    expect(quitProcess).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})
