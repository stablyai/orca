// The checks panel reads review comments on open and on every PR change; only Refresh may start WSL.
import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { WslDistroStoppedError } from '../../wsl/filesystem/wsl-unc-access-gate'

const { getPRComments } = vi.hoisted(() => ({ getPRComments: vi.fn(async () => []) }))

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../github/client/fetch/get-pr-comments', () => ({ getPRComments }))
vi.mock('../../workspaces/execution-host/project-runtime-git-options', () => ({
  getLocalProjectGhExecOptions: () => ({ wslDistro: 'Ubuntu' })
}))
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guardWslUncPathAccess: vi.fn(async (_path: string, read: () => Promise<unknown>, options) =>
    options?.wake ? read() : Promise.reject(new WslDistroStoppedError('Ubuntu'))
  )
}))
vi.mock('../../github/repositories/github-repo-routing', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertRegisteredGitHubRepo: () => ({ id: 'repo-1', path: 'C:\\src\\app' })
}))

const { registerGitHubPRReadHandlers } = await import('./github-pr-read-handlers')

function prCommentsHandler(): IpcHandleListener {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked routing and runtime options never read the store.
  registerGitHubPRReadHandlers({} as Store, ipc)
  return handlers.get('gh:prComments')!
}

it("refuses an unasked comments read of a stopped distro's project instead of running gh there", async () => {
  await expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: gh:prComments never reads its event.
    prCommentsHandler()({} as IpcMainInvokeEvent, { repoPath: 'C:\\src\\app', prNumber: 7 })
  ).rejects.toBeInstanceOf(WslDistroStoppedError)
  expect(getPRComments).not.toHaveBeenCalled()
})
