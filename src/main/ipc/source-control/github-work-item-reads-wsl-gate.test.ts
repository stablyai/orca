// Item reads by a restored page, typing or a poll are passive; only a user act may start WSL.
import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { WslDistroStoppedError } from '../../wsl/filesystem/wsl-unc-access-gate'

const { getWorkItemDetails, getWorkItem, getWorkItemByOwnerRepo } = vi.hoisted(() => ({
  getWorkItemDetails: vi.fn(async () => ({})),
  getWorkItem: vi.fn(async () => ({})),
  getWorkItemByOwnerRepo: vi.fn(async () => ({}))
}))

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../github/work-items/work-item-details', () => ({
  getWorkItemDetails
}))
vi.mock('../../github/client/fetch/get-work-item', () => ({ getWorkItem, getWorkItemByOwnerRepo }))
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

function handler(channel: string): IpcHandleListener {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (name, listener) => handlers.set(name, listener) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked routing and runtime options never read the store.
  registerGitHubWorkItemHandlers({} as Store, ipc)
  return handlers.get(channel)!
}

const item = { repoPath: 'C:\\src\\app', number: 7, type: 'pr' }

it.each([
  ['gh:workItemDetails', item, getWorkItemDetails],
  ['gh:workItem', item, getWorkItem],
  ['gh:workItemByOwnerRepo', { ...item, owner: 'o', repo: 'r' }, getWorkItemByOwnerRepo]
])(
  "%s refuses an unasked read of a stopped distro's project and runs it on a user act",
  async (channel, args, read) => {
    const listener = handler(channel)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these channels never read their event.
    const event = {} as IpcMainInvokeEvent
    await expect(listener(event, args)).rejects.toBeInstanceOf(WslDistroStoppedError)
    expect(read).not.toHaveBeenCalled()

    await listener(event, { ...args, wakeWslDistro: true })
    expect(read).toHaveBeenCalled()
  }
)
