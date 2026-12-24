import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertWslUncPathRunning: vi.fn()
}))

const { assertWslUncPathRunning, WslDistroStoppedError } =
  await import('../../../wsl/filesystem/wsl-unc-access-gate')
const { registerGitRemoteSyncHandlers } = await import('./sync-handlers')

it('refuses a safe-auto fork sync on a stopped distro instead of starting it', async () => {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate refuses before git:syncFork reads the store.
  const context = { store: {} } as unknown as FilesystemHandlerContext
  registerGitRemoteSyncHandlers(context, ipc)
  const refusal = new WslDistroStoppedError('orca-qa-f89')
  vi.mocked(assertWslUncPathRunning).mockRejectedValue(refusal)

  await expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: git:syncFork ignores its event.
    handlers.get('git:syncFork')?.({} as IpcMainInvokeEvent, {
      worktreePath: '\\\\wsl.localhost\\orca-qa-f89\\home\\qa\\repo',
      expectedUpstream: { owner: 'acme', repo: 'widgets' },
      background: true
    })
  ).rejects.toBe(refusal)
})
