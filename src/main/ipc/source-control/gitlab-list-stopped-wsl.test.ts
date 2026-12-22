// Listing GitLab items as the dialog opens, or a link preview, is no user act, so a stopped distro refuses (E9).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'
import type * as RepoAccess from './gitlab-repo-access'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const listWorkItems = vi.fn(async () => ({ items: [] }))
const getWorkItemByProjectRef = vi.fn(async () => null)

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../gitlab/work-items/work-item-queries', () => ({
  listWorkItems: () => listWorkItems(),
  getWorkItemByProjectRef: () => getWorkItemByProjectRef()
}))
vi.mock('./gitlab-repo-access', async (importOriginal) => ({
  ...(await importOriginal<typeof RepoAccess>()),
  assertRegisteredRepo: () => ({ id: 'repo-a', path: 'C:\\src\\a' }),
  localGitOptionArgs: () => [{ wslDistro: 'Ubuntu' }]
}))

import { registerGitLabWorkItemHandlers } from './gitlab-work-item-handlers'

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

function handlerOf(channel: string): (event: unknown, args: unknown) => Promise<unknown> {
  const handlers = new Map<string, (event: unknown, args: unknown) => Promise<unknown>>()
  const ipc = {
    handle: (channel: string, handler: (event: unknown, args: unknown) => Promise<unknown>) =>
      handlers.set(channel, handler)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked access reads nothing from the store.
  registerGitLabWorkItemHandlers({} as Store, ipc as unknown as IpcHandleRegistrar)
  return handlers.get(channel)!
}

it("refuses a stopped distro's GitLab item list without running glab", async () => {
  await expect(handlerOf('gitlab:listWorkItems')(null, { repoPath: 'C:\\src\\a' })).rejects.toThrow(
    "WSL distro 'Ubuntu' is not running"
  )
  expect(listWorkItems).not.toHaveBeenCalled()
})

it('lists GitLab items for a stopped distro when the user asked to start it', async () => {
  await expect(
    handlerOf('gitlab:listWorkItems')(null, { repoPath: 'C:\\src\\a', wakeWslDistro: true })
  ).resolves.toEqual({ items: [] })
})

it("refuses a stopped distro's link preview without running glab; a pasted link still looks up", async () => {
  const link = { repoPath: 'C:\\src\\a', host: 'gitlab.com', path: 'group/a', iid: 1, type: 'mr' }
  const lookup = handlerOf('gitlab:workItemByPath')
  await expect(lookup(null, { ...link, preview: true })).rejects.toThrow(
    "WSL distro 'Ubuntu' is not running"
  )
  expect(getWorkItemByProjectRef).not.toHaveBeenCalled()
  await expect(lookup(null, link)).resolves.toBeNull()
  expect(getWorkItemByProjectRef).toHaveBeenCalledOnce()
})
