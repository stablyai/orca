import type { IpcMainInvokeEvent } from 'electron'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Store } from '../persistence/loading-store/store'
import type { RendererShutdownCheckpointService } from '../core-desktop/renderer-shutdown-checkpoint-service'
import { registerAppHandlers } from './app'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent) => Promise<unknown>>(),
  relaunchApp: vi.fn(),
  announceRuntimeRelaunch: vi.fn(async () => {}),
  scheduleAppRelaunchExit: vi.fn(),
  quitProcess: vi.fn(),
  inspectInstalledBundleForRecovery: vi.fn(async (): Promise<{ status: string }> => ({
    status: 'ok'
  })),
  isInstalledBundleReplaced: vi.fn(async () => false)
}))

vi.mock('electron', () => ({
  app: {},
  BrowserWindow: {},
  dialog: {},
  ipcMain: {
    handle: (channel: string, handler: (event: IpcMainInvokeEvent) => Promise<unknown>) =>
      mocks.handlers.set(channel, handler),
    on: () => {}
  }
}))
vi.mock('../startup/quit/app-relaunch', () => ({
  relaunchApp: mocks.relaunchApp,
  announceRuntimeRelaunch: mocks.announceRuntimeRelaunch,
  scheduleAppRelaunchExit: mocks.scheduleAppRelaunchExit,
  setBeforeRelaunchHook: () => {},
  runBeforeRelaunchCleanup: async (hook?: () => void | Promise<void>) => hook?.()
}))
vi.mock('../startup/quit/process-quit-request', () => ({ quitProcess: mocks.quitProcess }))
vi.mock('../startup/quit/installed-bundle-replacement', () => ({
  isInstalledBundleReplaced: mocks.isInstalledBundleReplaced,
  inspectInstalledBundleForRecovery: mocks.inspectInstalledBundleForRecovery
}))
vi.mock('./renderer-requests/app-restart-request', () => ({
  routeAppRestartRequest: () => 'handled-here',
  isOrcaAppWindowRenderer: () => true
}))
vi.mock('../windows/windows-administrator-restart', () => ({
  prepareWindowsAdministratorRestart: () => ({ args: [] })
}))
vi.mock('./renderer-shutdown-checkpoint', () => ({
  registerRendererShutdownCheckpointHandler: () => {}
}))
vi.mock('./keyboard/macos-keyboard-layout-change-notifications', () => ({
  registerMacKeyboardLayoutChangeNotifications: () => {}
}))
vi.mock('./keyboard/macos-symbolic-hotkeys-probe', () => ({
  registerMacSymbolicHotkeysProbeHandler: () => {}
}))

const onBeforeRelaunch = vi.fn()
const onBeforeRelaunchExit = vi.fn()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  mocks.handlers.clear()
  vi.clearAllMocks()
  mocks.relaunchApp.mockImplementation(() => {
    throw new TypeError('relaunch unavailable')
  })
  registerAppHandlers(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restart handlers never read the store before relaunch registration.
    {} as Store,
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the checkpoint handler registration is mocked.
      rendererCheckpoint: {} as RendererShutdownCheckpointService,
      onBeforeRelaunch,
      onBeforeRelaunchExit
    }
  )
  return () => vi.useRealTimers()
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restart routing is mocked and never reads the sender.
const event = { sender: {} } as IpcMainInvokeEvent

it.each(['app:relaunch', 'app:restart', 'app:restartAsAdministrator'])(
  '%s rejects a failed relaunch before any cleanup or quit',
  async (channel) => {
    await expect(mocks.handlers.get(channel)!(event)).rejects.toThrow('relaunch unavailable')
    await vi.advanceTimersByTimeAsync(150)
    expect(onBeforeRelaunch).not.toHaveBeenCalled()
    expect(onBeforeRelaunchExit).not.toHaveBeenCalled()
    expect(mocks.announceRuntimeRelaunch).not.toHaveBeenCalled()
    expect(mocks.scheduleAppRelaunchExit).not.toHaveBeenCalled()
    expect(mocks.quitProcess).not.toHaveBeenCalled()
  }
)

it('registers the restart before cleanup and quits after the paint delay', async () => {
  mocks.relaunchApp.mockImplementation(() => {
    expect(onBeforeRelaunch).not.toHaveBeenCalled()
  })
  await mocks.handlers.get('app:restart')!(event)
  expect(mocks.relaunchApp).toHaveBeenCalledExactlyOnceWith('admin-restart')
  expect(onBeforeRelaunch).toHaveBeenCalledOnce()
  expect(mocks.quitProcess).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(150)
  expect(mocks.quitProcess).toHaveBeenCalledOnce()

  // Partial install keeps app:isInstalledBundleReplaced true (blocking reload) while app:restart rejects before relaunch.
  vi.clearAllMocks()
  mocks.isInstalledBundleReplaced.mockResolvedValueOnce(true)
  mocks.inspectInstalledBundleForRecovery.mockResolvedValueOnce({ status: 'incomplete' })
  expect(await mocks.handlers.get('app:isInstalledBundleReplaced')!(event)).toBe(true)
  await expect(mocks.handlers.get('app:restart')!(event)).rejects.toThrow('incomplete')
  await vi.advanceTimersByTimeAsync(150)
  expect(
    [mocks.relaunchApp, onBeforeRelaunch, mocks.quitProcess].map((f) => f.mock.calls.length)
  ).toEqual([0, 0, 0])
})
