// Opening a base-ref picker is no user act: a stopped distro refuses its search; Retry's wake runs it (E9).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const searchBaseRefDetails = vi.fn(async () => [{ refName: 'origin/main' }])

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../git/refs/resolution/repo-base-ref-search', () => ({
  searchBaseRefDetails: () => searchBaseRefDetails()
}))
vi.mock('../../workspaces/execution-host/project-runtime-git-options', () => ({
  getProjectRuntimeReadGitOptions: () => ({ wslDistro: 'Ubuntu' })
}))

import { registerBaseRefQueryHandlers } from './base-ref-query-handlers'

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it("refuses a stopped distro's branch search unless the user's Retry wakes it", async () => {
  const handlers = new Map<string, (event: unknown, args: unknown) => Promise<unknown>>()
  const ipc = {
    handle: (channel: string, handler: (event: unknown, args: unknown) => Promise<unknown>) =>
      handlers.set(channel, handler)
  }
  const repo = {
    id: 'repo-a',
    path: 'C:\\src\\a',
    displayName: 'a',
    badgeColor: '#000',
    addedAt: 0
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only getRepo.
  const store = { getRepo: () => repo } as unknown as Store
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only handle is called.
  registerBaseRefQueryHandlers(store, ipc as unknown as IpcHandleRegistrar)
  const searchRefs = handlers.get('repos:searchBaseRefs')!

  await expect(searchRefs(null, { repoId: 'repo-a', query: '' })).rejects.toThrow(
    "WSL distro 'Ubuntu' is not running"
  )
  expect(searchBaseRefDetails).not.toHaveBeenCalled()

  await expect(
    searchRefs(null, { repoId: 'repo-a', query: '', wakeWslDistro: true })
  ).resolves.toEqual(['origin/main'])
})
