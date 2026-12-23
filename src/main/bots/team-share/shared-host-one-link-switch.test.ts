import { expect, it } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import { initializeActiveTeamProfile } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { onSharedHostOneLinkTurnedOff, sharedHostOneLinkOn } from './shared-host-one-link-switch'

const cloud = {
  userId: 'user_a',
  cloudProfileId: 'cloud_a',
  email: 'a@example.test',
  linkedAt: 1
}

function signedInWith(flags: Record<string, boolean>): void {
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  initializeActiveTeamProfile(
    '/orca-one-link',
    profile
  )({
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    capabilities: { flags, refreshedAt: 1 }
  })
}

it('is off, and this computer lists no lanes, until Orca Cloud says on', () => {
  const runtime = new OrcaRuntimeService()
  const now = () => ({
    on: sharedHostOneLinkOn(),
    listed: runtime.getStatus().capabilities?.includes('relay.link-lanes.v1')
  })
  expect(now()).toEqual({ on: false, listed: false })
  signedInWith({})
  expect(now()).toEqual({ on: false, listed: false })
  signedInWith({ 'bots.sharedHostOneLink': true })
  expect(now()).toEqual({ on: true, listed: true })
  signedInWith({ 'bots.sharedHostOneLink': false })
  expect(now()).toEqual({ on: false, listed: false })
})

it('says when it turns off, once, until nothing follows it', async () => {
  signedInWith({ 'bots.sharedHostOneLink': true })
  let turnedOff = 0
  const stop = onSharedHostOneLinkTurnedOff(() => void (turnedOff += 1))
  const says = async (on: boolean) => {
    signedInWith({ 'bots.sharedHostOneLink': on })
    await Promise.resolve()
    return turnedOff
  }
  expect(await says(true)).toBe(0)
  expect(await says(false)).toBe(1)
  expect(await says(false)).toBe(1)
  expect(await says(true)).toBe(1)
  stop()
  expect(await says(false)).toBe(1)
})
