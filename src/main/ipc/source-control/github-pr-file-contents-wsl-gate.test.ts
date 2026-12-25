// A diff section scrolled into view reads file contents; only a Reload or expand click may start WSL.
import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { WslDistroStoppedError } from '../../wsl/filesystem/wsl-unc-access-gate'

const { getPRFileContents } = vi.hoisted(() => ({ getPRFileContents: vi.fn(async () => ({})) }))

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../github/pull-requests/files/pull-request-file-contents', () => ({
  getPRFileContents
}))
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
  assertRegisteredGitHubRepo: () => ({ id: 'repo-1', path: 'C:\\src\\app' }),
  getGitHubLocalGitOptionArgs: () => [{ wslDistro: 'Ubuntu' }]
}))

const { registerGitHubWorkItemHandlers } = await import('./github-work-item-handlers')

function prFileContentsHandler(): IpcHandleListener {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked routing and runtime options never read the store.
  registerGitHubWorkItemHandlers({} as Store, ipc)
  return handlers.get('gh:prFileContents')!
}

const fileArgs = {
  repoPath: 'C:\\src\\app',
  prNumber: 7,
  path: 'a.ts',
  status: 'modified',
  headSha: 'h',
  baseSha: 'b'
}

it("refuses an unasked file read of a stopped distro's project and runs it on a Reload click", async () => {
  const handler = prFileContentsHandler()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: gh:prFileContents never reads its event.
  const event = {} as IpcMainInvokeEvent
  await expect(handler(event, fileArgs)).rejects.toBeInstanceOf(WslDistroStoppedError)
  expect(getPRFileContents).not.toHaveBeenCalled()

  await handler(event, { ...fileArgs, wakeWslDistro: true })
  expect(getPRFileContents).toHaveBeenCalled()
})
