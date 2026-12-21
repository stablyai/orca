// Details read by a restored page are passive; a dialog click, Retry or Refresh may start WSL.
import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { WslDistroStoppedError } from '../../wsl/filesystem/wsl-unc-access-gate'

const { getWorkItemDetails } = vi.hoisted(() => ({ getWorkItemDetails: vi.fn(async () => ({})) }))

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../github/work-items/work-item-details', () => ({
  getWorkItemDetails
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
vi.mock('./github-repo-routing', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertRegisteredGitHubRepo: () => ({ id: 'repo-1', path: 'C:\\src\\app' }),
  getGitHubLocalGitOptionArgs: () => [{ wslDistro: 'Ubuntu' }]
}))

const { registerGitHubWorkItemHandlers } = await import('./github-work-item-handlers')

function workItemDetailsHandler(): IpcHandleListener {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked routing and runtime options never read the store.
  registerGitHubWorkItemHandlers({} as Store, ipc)
  return handlers.get('gh:workItemDetails')!
}

const detailsArgs = { repoPath: 'C:\\src\\app', number: 7, type: 'pr' }

it("refuses an unasked details read of a stopped distro's project and runs it on a user act", async () => {
  const handler = workItemDetailsHandler()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: gh:workItemDetails never reads its event.
  const event = {} as IpcMainInvokeEvent
  await expect(handler(event, detailsArgs)).rejects.toBeInstanceOf(WslDistroStoppedError)
  expect(getWorkItemDetails).not.toHaveBeenCalled()

  await handler(event, { ...detailsArgs, wakeWslDistro: true })
  expect(getWorkItemDetails).toHaveBeenCalled()
})
