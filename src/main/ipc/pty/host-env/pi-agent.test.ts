import { describe, expect, it } from 'vitest'
import { getInheritedAgentSessionStampEnvKeysToDelete } from './pi-agent'

const EXPECTED_HOST_CREDENTIAL_KEYS = [
  'TOPO_AZURE_DEVOPS_TOKEN',
  'TOPO_AZURE_DEVOPS_PAT',
  'TOPO_AZURE_DEVOPS_ACCESS_TOKEN',
  'TOPO_GITEA_TOKEN',
  'TOPO_BITBUCKET_ACCESS_TOKEN',
  'TOPO_BITBUCKET_API_TOKEN'
] as const

describe('getInheritedAgentSessionStampEnvKeysToDelete', () => {
  it('includes all Topo host credential keys unless overridden in spawnEnv', () => {
    const defaultDeletions = getInheritedAgentSessionStampEnvKeysToDelete(undefined)
    for (const key of EXPECTED_HOST_CREDENTIAL_KEYS) {
      expect(defaultDeletions).toContain(key)
    }

    const withOverride = getInheritedAgentSessionStampEnvKeysToDelete({
      TOPO_AZURE_DEVOPS_TOKEN: 'explicit-value'
    })
    expect(withOverride).not.toContain('TOPO_AZURE_DEVOPS_TOKEN')
    expect(withOverride).toContain('TOPO_AZURE_DEVOPS_PAT')
    expect(withOverride).toContain('TOPO_GITEA_TOKEN')
  })
})
