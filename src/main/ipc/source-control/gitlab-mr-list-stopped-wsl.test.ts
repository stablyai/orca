// Tasks lists a project's GitLab merge requests as it opens: no user act, so a stopped distro refuses (E9).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'
import type * as RepoAccess from './gitlab-repo-access'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const listMergeRequests = vi.fn(async () => ({ items: [] }))

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../gitlab/merge-requests/merge-request-list', () => ({
  listMergeRequests: () => listMergeRequests()
}))
vi.mock('./gitlab-repo-access', async (importOriginal) => ({
  ...(await importOriginal<typeof RepoAccess>()),
  assertRegisteredRepo: () => ({ id: 'repo-a', path: 'C:\\src\\a' })
}))
vi.mock('../../workspaces/execution-host/project-runtime-git-options', () => ({
  getLocalProjectWorktreeGitOptions: () => ({ wslDistro: 'Ubuntu' })
}))

import { registerGitLabMergeRequestQueryHandlers } from './gitlab-merge-request-query-handlers'

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it("refuses a stopped distro's merge request list without running glab", async () => {
  const handlers = new Map<string, (event: unknown, args: unknown) => Promise<unknown>>()
  const ipc = {
    handle: (channel: string, handler: (event: unknown, args: unknown) => Promise<unknown>) =>
      handlers.set(channel, handler)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked access reads nothing from the store.
  registerGitLabMergeRequestQueryHandlers({} as Store, ipc as unknown as IpcHandleRegistrar)

  await expect(handlers.get('gitlab:listMRs')!(null, { repoPath: 'C:\\src\\a' })).rejects.toThrow(
    "WSL distro 'Ubuntu' is not running"
  )
  expect(listMergeRequests).not.toHaveBeenCalled()
})
