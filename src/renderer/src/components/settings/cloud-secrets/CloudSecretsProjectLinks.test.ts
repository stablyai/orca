import { describe, expect, it } from 'vitest'
import { linkedProjectSecretTargets } from './CloudSecretsProjectLinks'

const cloudTarget = {
  kind: 'orca-cloud' as const,
  projectId: 'env_1',
  machineSize: 'standard' as const,
  secretProviderMode: 'cloud-vault' as const
}

describe('Cloud secrets › Project links', () => {
  it('lists projects on Orca Cloud, opening each through a repository it has here', () => {
    const projects = [
      { id: 'p1', displayName: 'Web', cloudTarget, sourceRepoIds: ['gone', 'r1'] },
      { id: 'p2', displayName: 'Local only', sourceRepoIds: ['r2'] },
      { id: 'p3', displayName: 'Elsewhere', cloudTarget, sourceRepoIds: ['gone'] }
    ]
    expect(linkedProjectSecretTargets(projects, new Set(['r1', 'r2']))).toEqual([
      { id: 'p1', name: 'Web', repoId: 'r1' }
    ])
  })
})
