import { expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/orca-test', on: vi.fn(), isPackaged: false },
  shell: { openExternal: vi.fn(), showItemInFolder: vi.fn() },
  dialog: {},
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: vi.fn() }
}))

it('registers every shell channel on the lazy shell IPC group', async () => {
  const { registerShellHandlers } = await import('../shell/shell')
  const { SHELL_IPC_CHANNELS } = await import('./lazy-setup-ipc-handlers')
  const registered: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration never reads the store.
  registerShellHandlers({} as Store, undefined, {
    handle: (channel: string) => registered.push(channel)
  })
  expect(registered.sort()).toEqual([...SHELL_IPC_CHANNELS].sort())
})
