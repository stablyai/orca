import { expect, it } from 'vitest'
import { agentModelCatalogFingerprintForRecord } from './agent-model-catalog-fingerprint'

it('scopes record catalogs by the saved chat profile', () => {
  const record = {
    provider: 'omp',
    accountHome: { variable: 'PI_CODING_AGENT_DIR' as const, path: '/home/u/.omp/agent' },
    location: {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: 'w',
      workspaceKind: 'folder' as const
    }
  }
  const base = agentModelCatalogFingerprintForRecord(record)
  const work = agentModelCatalogFingerprintForRecord({ ...record, options: { profile: 'work' } })
  expect(work).not.toBe(base)
  expect(agentModelCatalogFingerprintForRecord({ ...record, options: { profile: 'work' } })).toBe(
    work
  )
})
