// The new-workspace dialog's slug read is no user act: a stopped distro's repo answers null before any Git (E9).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'
import type * as Routing from './github-repo-routing'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const gitExecFileAsync = vi.fn(async () => ({ stdout: '', stderr: '' }))
const repo = {
  id: 'repo-a',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\a',
  displayName: 'a',
  badgeColor: '#000',
  addedAt: 0
}

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../git/command-runner/git-exec-file', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  gitExecFileAsync: () => gitExecFileAsync()
}))
vi.mock('./github-repo-routing', async (importOriginal) => ({
  ...(await importOriginal<typeof Routing>()),
  assertRegisteredGitHubRepo: () => repo,
  getGitHubLocalGitOptionArgs: () => []
}))

import { registerGitHubPRReadHandlers } from './github-pr-read-handlers'

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it("answers a stopped distro's repo slug with null and runs no Git", async () => {
  const handlers = new Map<string, (event: unknown, args: unknown) => unknown>()
  const ipc = {
    handle: (channel: string, handler: (event: unknown, args: unknown) => unknown) =>
      handlers.set(channel, handler)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked routing reads nothing from the store.
  registerGitHubPRReadHandlers({} as Store, ipc as unknown as IpcHandleRegistrar)

  await expect(handlers.get('gh:repoSlug')!(null, { repoPath: repo.path })).resolves.toBeNull()
  expect(gitExecFileAsync).not.toHaveBeenCalled()
})
