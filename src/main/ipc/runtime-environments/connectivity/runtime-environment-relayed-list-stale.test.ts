// A paired machine's relayed-host socket is ready again: each window is told which machine, so it
// reads that machine's WSL host list alone instead of every paired machine's.
import { expect, it, vi } from 'vitest'
import type * as Connection from '../relayed-wsl/relayed-wsl-host-connection'
import { RELAYED_WSL_HOST_LIST_STALE_CHANNEL } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-list-channel'

const { send, stale } = vi.hoisted(() => ({
  send: vi.fn(),
  stale: { report: (_pairedEnvironmentId: string): void => {} }
}))
vi.mock('electron', () => ({
  ipcMain: { handle: () => {}, removeHandler: () => {} },
  BrowserWindow: {
    getAllWindows: () => [{ isDestroyed: () => false, webContents: { send } }]
  }
}))
vi.mock('../relayed-wsl/relayed-wsl-host-connection', async (importOriginal) => ({
  ...(await importOriginal<typeof Connection>()),
  onRelayedWslHostListStale: (listener: (pairedEnvironmentId: string) => void) => {
    stale.report = listener
  }
}))

const { registerRuntimeEnvironmentConnectivityHandlers } =
  await import('./runtime-environment-connectivity-handlers')

it('names the machine whose list is stale to each window', () => {
  registerRuntimeEnvironmentConnectivityHandlers({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registering reads no store.
    store: {} as never,
    getUserDataPath: () => '',
    invalidateTransport: () => {}
  })
  stale.report('win')
  expect(send.mock.calls).toEqual([[RELAYED_WSL_HOST_LIST_STALE_CHANNEL, 'win']])
})
