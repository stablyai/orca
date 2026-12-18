import { expect, it, vi } from 'vitest'

// Git on Windows cannot read a WSL Linux path, so the remote resolves only through the distro.
vi.mock('./repository-ref', () => ({
  getAzureDevOpsRepoRef: vi.fn(async (_repoPath: string, _connectionId, gitOptions) =>
    gitOptions?.wslDistro === 'Ubuntu'
      ? { organization: 'org', project: 'proj', repository: 'repo' }
      : null
  )
}))

import { getForgeProviderById } from '../source-control/forge-provider'

it('resolves a WSL repository remote through the distro the create request names', async () => {
  // Why same base and head: validation runs right after the remote lookup, before any request.
  const result = await getForgeProviderById('azure-devops').createReview?.(
    '/home/dev/repo',
    { provider: 'azure-devops', base: 'main', head: 'main', title: 'A change' },
    'local',
    { localGitExecOptions: { wslDistro: 'Ubuntu' } }
  )

  expect(result).toMatchObject({ ok: false, reason: 'same_base_branch' })
})
