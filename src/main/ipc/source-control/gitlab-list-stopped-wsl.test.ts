// Listing GitLab items as the dialog opens is no user act, so a stopped distro refuses; a Retry wakes it (E9).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'
import type * as RepoAccess from './gitlab-repo-access'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const listWorkItems = vi.fn(async () => ({ items: [] }))

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../gitlab/work-items/work-item-queries', () => ({
  listWorkItems: () => listWorkItems(),
  getWorkItemByProjectRef: vi.fn()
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

function listHandler(): (event: unknown, args: unknown) => Promise<unknown> {
  const handlers = new Map<string, (event: unknown, args: unknown) => Promise<unknown>>()
  const ipc = {
    handle: (channel: string, handler: (event: unknown, args: unknown) => Promise<unknown>) =>
      handlers.set(channel, handler)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked access reads nothing from the store.
  registerGitLabWorkItemHandlers({} as Store, ipc as unknown as IpcHandleRegistrar)
  return handlers.get('gitlab:listWorkItems')!
}

it("refuses a stopped distro's GitLab item list without running glab", async () => {
  await expect(listHandler()(null, { repoPath: 'C:\\src\\a' })).rejects.toThrow(
    "WSL distro 'Ubuntu' is not running"
  )
  expect(listWorkItems).not.toHaveBeenCalled()
})

it('lists GitLab items for a stopped distro when the user asked to start it', async () => {
  await expect(
    listHandler()(null, { repoPath: 'C:\\src\\a', wakeWslDistro: true })
  ).resolves.toEqual({ items: [] })
})
