import { describe, expect, it } from 'vitest'
import {
  ORCA_CLOUD_CONNECTORS,
  ORCA_DIRECT_CONNECTORS,
  OrcaAdapterError,
  OrgProfileRegistry,
  assertNoOrcaCloud,
  createInMemoryOrcaTransport,
  createOrcaAdapter,
  type OrcaAuditEntry,
  type OrcaCaller
} from './index'

describe('orca-adapter zero-Orca-Cloud guard', () => {
  it('refuses a profile signed in to Orca Cloud', () => {
    expect(() =>
      assertNoOrcaCloud({
        profileId: 'lh-prod',
        orcaCloudSignedIn: true,
        enabledConnectors: []
      })
    ).toThrowError(OrcaAdapterError)
  })

  it('refuses mobile off-Tailscale cloud relay', () => {
    expect(() =>
      assertNoOrcaCloud({
        profileId: 'lh-prod',
        orcaCloudSignedIn: false,
        enabledConnectors: [],
        mobileCloudRelayEnabled: true
      })
    ).toThrowError(OrcaAdapterError)
  })

  it('refuses every Orca Cloud connector (including webhooks)', () => {
    for (const connector of ORCA_CLOUD_CONNECTORS) {
      expect(() =>
        assertNoOrcaCloud({
          profileId: 'lh-prod',
          orcaCloudSignedIn: false,
          enabledConnectors: [connector.toUpperCase()]
        })
      ).toThrowError(OrcaAdapterError)
    }
  })

  it('allows signed-out profiles with direct-only connectors or none', () => {
    expect(() =>
      assertNoOrcaCloud({
        profileId: 'lh-prod',
        orcaCloudSignedIn: false,
        enabledConnectors: []
      })
    ).not.toThrow()

    expect(() =>
      assertNoOrcaCloud({
        profileId: 'lh-prod',
        orcaCloudSignedIn: false,
        enabledConnectors: [...ORCA_DIRECT_CONNECTORS]
      })
    ).not.toThrow()
  })

  it('blocks RPC dispatch and records an audit denial when a profile uses Orca Cloud', async () => {
    const registry = new OrgProfileRegistry([
      { orgId: 'lh', profileId: 'lh-prod', endpoint: 'ws://100.110.82.11:7751', maxWorkers: 5 }
    ])
    const { transport, state } = createInMemoryOrcaTransport()
    const audit: OrcaAuditEntry[] = []
    const adapter = createOrcaAdapter({
      registry,
      transport,
      onAudit: (entry) => audit.push(entry),
      getProfileCloudStatus: () => ({
        profileId: 'lh-prod',
        orcaCloudSignedIn: false,
        enabledConnectors: ['slack', 'webhooks']
      })
    })
    const omar: OrcaCaller = { memberId: 'omar', orgId: 'lh', role: 'owner', source: 'app' }

    await expect(adapter.listBots(omar, 'lh')).rejects.toMatchObject({
      code: 'ORCA_CLOUD_FORBIDDEN'
    })
    expect(state.calls).toHaveLength(0)
    expect(audit).toHaveLength(1)
    expect(audit[0]?.allowed).toBe(false)
  })
})
