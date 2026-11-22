import { describe, expect, it } from 'vitest'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import { cloudBotsAccessFor } from './use-cloud-bots-access'

function connected(flags: Record<string, boolean>): OrcaProfileAuthStatus {
  return {
    activeProfileId: 'p1',
    configured: true,
    state: 'connected',
    persistence: 'encrypted',
    orcaCloudForced: true,
    capabilities: { flags, refreshedAt: 1 }
  }
}

describe('cloud bots access from auth capabilities', () => {
  it('creates with cloud.bots, reads with cloud.bots.read alone, and is off otherwise', () => {
    expect(cloudBotsAccessFor(connected({ 'cloud.bots': true, 'cloud.bots.read': true }))).toBe(
      'create'
    )
    expect(cloudBotsAccessFor(connected({ 'cloud.bots.read': true }))).toBe('read')
    expect(cloudBotsAccessFor(connected({}))).toBe('off')
    expect(cloudBotsAccessFor(null)).toBe('off')
  })
})
