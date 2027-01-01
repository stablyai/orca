import { describe, expect, it } from 'vitest'
import { assertApprovalProvisioningProfile } from '../../../../config/scripts/native-build/macos/approval-provisioning-profile.mjs'

const team = 'TEAM',
  app = `${team}.com.stablyai.orca.computer-use.approval`
const profile = (changes: Record<string, unknown> = {}) => ({
  teams: [team],
  expires: 2000,
  entitlements: {
    'application-identifier': app,
    'com.apple.developer.team-identifier': team,
    'keychain-access-groups': [app],
    ...changes
  }
})

describe('privileged approval provisioning scope', () => {
  it.each([app, 'TEAM.*', 'TEAM.com.stablyai.*'])(
    'accepts an authorizing exact or terminal wildcard ID: %s',
    (id) => {
      expect(() =>
        assertApprovalProvisioningProfile(profile({ 'application-identifier': id }), team, 1000)
      ).not.toThrow()
    }
  )
  it.each([
    { 'application-identifier': 'TEAM.other.app' },
    { 'application-identifier': 'OTHER.*' },
    { 'application-identifier': 'TEAM.com.*.approval' },
    { 'com.apple.developer.team-identifier': 'OTHER' },
    { 'keychain-access-groups': ['TEAM.other.app'] },
    { 'com.apple.application-identifier': 'TEAM.other.app' }
  ])('rejects profile widening/mismatch: %j', (change) => {
    expect(() => assertApprovalProvisioningProfile(profile(change), team, 1000)).toThrow()
  })
  it('accepts the macOS identifier alias and rejects expiry', () => {
    expect(() =>
      assertApprovalProvisioningProfile(
        profile({ 'application-identifier': undefined, 'com.apple.application-identifier': app }),
        team,
        1000
      )
    ).not.toThrow()
    expect(() => assertApprovalProvisioningProfile(profile(), team, 2000)).toThrow()
  })
})
