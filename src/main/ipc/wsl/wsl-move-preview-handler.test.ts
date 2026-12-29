import { ipcMain } from 'electron'
import { expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  track: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere', getVersion: () => '0.0.0' },
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) =>
      state.handlers.set(channel, listener),
    removeHandler: () => {}
  }
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  wslHostsAcceptNewWork: () => true,
  wslHostsOptedIn: () => true
}))
vi.mock('../../telemetry/client', () => ({ track: state.track }))

import { registerWslMoveHandlers } from './wsl-move-handlers'

it("reports a failed preview in the dialog as the user's", async () => {
  const driverDeps = (): never => {
    throw new Error('wsl_move_already_in_flight')
  }
  registerWslMoveHandlers(ipcMain, '/nowhere', () => true, driverDeps)
  const preview = state.handlers.get('wslMove:preview')
  await expect(preview?.({ sender: { id: 1 } }, { distro: 'Ubuntu' })).rejects.toThrow(
    'wsl_move_already_in_flight'
  )
  expect(state.track).toHaveBeenCalledWith(
    'wsl_move',
    expect.objectContaining({
      outcome: 'preview_failed',
      reset_reason: 'move_in_flight',
      initiator: 'user'
    })
  )
})
