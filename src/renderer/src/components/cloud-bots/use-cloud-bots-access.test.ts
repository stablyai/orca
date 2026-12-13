import { describe, expect, it } from 'vitest'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import { cloudBotsAccessFor, cloudBotsSignInNeededFor } from './use-cloud-bots-access'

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

describe('New bot Orca Cloud sign-in row', () => {
  const signedOut = (over: Partial<OrcaProfileAuthStatus> = {}): OrcaProfileAuthStatus => ({
    activeProfileId: 'p1',
    configured: true,
    state: 'local',
    persistence: 'none',
    orcaCloudForced: true,
    ...over
  })

  it('asks to sign in where Orca Cloud is shown and sign-in is set up, as Run on does', () => {
    expect(cloudBotsSignInNeededFor(signedOut())).toBe(true)
    expect(cloudBotsSignInNeededFor(signedOut({ state: 'reconnect-required' }))).toBe(true)
  })

  it('stays hidden where Orca Cloud is off, sign-in is not set up, or someone is signed in', () => {
    expect(cloudBotsSignInNeededFor(signedOut({ orcaCloudForced: undefined }))).toBe(false)
    expect(cloudBotsSignInNeededFor(signedOut({ orcaCloudForced: false }))).toBe(false)
    expect(cloudBotsSignInNeededFor(signedOut({ configured: false, state: 'unconfigured' }))).toBe(
      false
    )
    expect(cloudBotsSignInNeededFor(connected({}))).toBe(false)
    expect(cloudBotsSignInNeededFor(null)).toBe(false)
  })
})
