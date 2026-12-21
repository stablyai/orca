// The sidebar cards' and phones' PR poll is passive (E9): it must not run gh or glab in the stopped
// WSL distro of a Windows-drive project, and must refuse rather than answer "no review".
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../../../wsl/discovery/wsl-background-distro-gate'
import type { Repo } from '../../../../../../shared/repository/repo-types'

const { readHostedReviewForBranch } = vi.hoisted(() => ({
  readHostedReviewForBranch: vi.fn(async () => ({ review: null }))
}))
vi.mock('../../../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../../../../source-control/hosted-review', () => ({ readHostedReviewForBranch }))

import { HOSTED_REVIEW_METHODS } from './hosted-review'
import { RuntimeHostedReviewCommands } from '../../../../integrations/reviews/runtime-hosted-review-commands'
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

it("refuses a client's PR poll while the project's WSL runtime distro is stopped", async () => {
  const method = HOSTED_REVIEW_METHODS.find((entry) => entry.name === 'hostedReview.forBranch')!
  const runtime = new RuntimeHostedReviewCommands({
    resolveRepo: async () => repo,
    resolveTarget: async () => ({ repo, repoPath: repo.path }),
    getExecutionOptions: () => ({ localGitExecOptions: { wslDistro: 'Ubuntu' } }),
    recordCreated: () => {}
  })
  type Context = Parameters<typeof method.handler>[1]

  await expect(
    method.handler(
      { repo: 'repo', branch: 'main', admissionTier: undefined },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only runtime.getHostedReviewForBranch.
      { runtime } as unknown as Context
    )
  ).rejects.toThrow("WSL distro 'Ubuntu' is not running.")
  expect(readHostedReviewForBranch).not.toHaveBeenCalled()
})
