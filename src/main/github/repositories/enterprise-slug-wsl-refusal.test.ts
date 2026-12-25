// A stopped distro's refused remote read is unknown (undefined), never a cacheable "no GitHub origin".
import { expect, it, vi } from 'vitest'
import { WslGitSkippedError } from '../../git/command-runner/host-routing/local-git-runtime-route'

vi.mock('../../git/command-runner/git-exec-file', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  gitExecFileAsync: async () => {
    throw new WslGitSkippedError('Ubuntu', 'distro-stopped')
  }
}))

import { getEnterpriseGitHubRepoSlug } from './github-enterprise-repository'

it('answers unknown when the origin read was refused for a stopped distro', async () => {
  await expect(
    getEnterpriseGitHubRepoSlug('/tmp/orca-enterprise-refusal', null, {
      localGitExecOptions: { wslDistro: 'Ubuntu', admissionTier: 'background' }
    })
  ).resolves.toBeUndefined()
})
