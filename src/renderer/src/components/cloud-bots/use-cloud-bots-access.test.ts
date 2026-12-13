import { describe, expect, it } from 'vitest'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import { cloudBotsAccessFor, cloudBotsOfferGapFor } from './use-cloud-bots-access'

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

describe('New bot Orca Cloud row before a bot can be placed there', () => {
  const signedOut = (over: Partial<OrcaProfileAuthStatus> = {}): OrcaProfileAuthStatus => ({
    activeProfileId: 'p1',
    configured: true,
    state: 'local',
    persistence: 'none',
    orcaCloudForced: true,
    ...over
  })

  it('asks to sign in where Orca Cloud is shown and sign-in is set up, as Run on does', () => {
    expect(cloudBotsOfferGapFor(signedOut())).toBe('sign-in')
    expect(cloudBotsOfferGapFor(signedOut({ state: 'reconnect-required' }))).toBe('sign-in')
  })

  it('says cloud bots are not on for a signed-in account without cloud.bots', () => {
    expect(cloudBotsOfferGapFor(connected({}))).toBe('not-on')
    expect(cloudBotsOfferGapFor(connected({ 'cloud.bots.read': true }))).toBe('not-on')
    expect(cloudBotsOfferGapFor(connected({ 'cloud.bots': true }))).toBeNull()
  })

  it('shows nothing where Orca Cloud is off or sign-in is not set up', () => {
    expect(cloudBotsOfferGapFor(signedOut({ orcaCloudForced: undefined }))).toBeNull()
    expect(cloudBotsOfferGapFor(signedOut({ orcaCloudForced: false }))).toBeNull()
    expect(cloudBotsOfferGapFor(connected({ 'cloud.bots': true }))).toBeNull()
    expect(
      cloudBotsOfferGapFor({ ...connected({}), orcaCloudForced: undefined, capabilities: undefined })
    ).toBeNull()
    expect(cloudBotsOfferGapFor(signedOut({ configured: false, state: 'unconfigured' }))).toBeNull()
    expect(cloudBotsOfferGapFor(null)).toBeNull()
  })
})
