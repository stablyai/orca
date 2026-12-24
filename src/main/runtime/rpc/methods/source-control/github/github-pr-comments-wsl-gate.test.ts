// A paired or mobile client's comments read is passive (E9): it must not start the stopped WSL
// distro a Windows-drive project's gh runs in, and must refuse rather than answer empty.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../../../wsl/discovery/wsl-background-distro-gate'
import type { Repo } from '../../../../../../shared/repository/repo-types'

const { getPRComments } = vi.hoisted(() => ({ getPRComments: vi.fn(async () => []) }))
vi.mock('../../../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../../../../github/client/fetch/get-pr-comments', () => ({ getPRComments }))

import { GITHUB_PULL_REQUEST_METHODS } from './github-pull-request-methods'
import { RuntimeGitHubReviewQueryCommands } from '../../../../integrations/github/runtime-github-review-query-commands'
import { resetWslStoppedDistroHoldsForTests } from '../../../../../wsl/filesystem/wsl-stopped-distro-hold'

const platform = process.platform
const repo: Repo = {
  id: 'repo',
  path: 'C:\\src\\app',
  displayName: 'app',
  badgeColor: '',
  addedAt: 0,
  kind: 'git'
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it("refuses a client's comments read while the project's WSL runtime distro is stopped", async () => {
  const method = GITHUB_PULL_REQUEST_METHODS.find((entry) => entry.name === 'github.prComments')!
  const runtime = new RuntimeGitHubReviewQueryCommands({
    resolveRepo: async () => repo,
    getLocalGitArgs: () => [{ wslDistro: 'Ubuntu' }]
  })
  type Context = Parameters<typeof method.handler>[1]

  await expect(
    method.handler(
      { repo: 'repo', prNumber: 7 },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only runtime.getRepoPRComments.
      { runtime } as unknown as Context
    )
  ).rejects.toThrow("WSL distro 'Ubuntu' is not running.")
  expect(getPRComments).not.toHaveBeenCalled()
})
