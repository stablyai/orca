import { afterEach, describe, expect, it } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { BotsDisabledError } from '../../../shared/bots-switch'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  areHostBotsEnabled,
  assertHostBotsEnabled,
  assertTeamAllowsBots,
  BOTS_BLOCKED_BY_TEAM,
  botsBlockedByTeam
} from './bot-team-policy'

const ROOT = '/orca-bots-policy-test'

function setTeamBotsFlag(allowed: boolean | undefined): void {
  const cloud = {
    userId: 'user_1',
    cloudProfileId: 'cloud_1',
    email: 'member@example.test',
    linkedAt: 1,
    activeOrgId: 'org_1'
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  const finish = initializeActiveTeamProfile(ROOT, profile)
  finish({
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    capabilities: {
      flags: {
        team_settings: true,
        ...(allowed === undefined ? {} : { [ORCA_CLOUD_TEAM_POLICY_FLAGS.bots]: allowed })
      },
      teamPolicy: { orgIds: ['org_1'] },
      refreshedAt: 1
    }
  })
}

afterEach(() => {
  const profile = createDefaultLocalOrcaProfile(1)
  initializeActiveTeamProfile(ROOT, profile)(undefined)
  observeActiveTeamSession(ROOT, profile.id, undefined)
})

describe('bot-team-policy', () => {
  it('defaults to allowed when no policy or unset flag is present', () => {
    expect(botsBlockedByTeam()).toBe(false)
    expect(areHostBotsEnabled({ botsEnabled: true })).toBe(true)
    expect(() => assertTeamAllowsBots()).not.toThrow()
    expect(() => assertHostBotsEnabled({ botsEnabled: true })).not.toThrow()

    setTeamBotsFlag(undefined)
    expect(botsBlockedByTeam()).toBe(false)
    expect(areHostBotsEnabled({ botsEnabled: true })).toBe(true)

    setTeamBotsFlag(true)
    expect(botsBlockedByTeam()).toBe(false)
    expect(areHostBotsEnabled({ botsEnabled: true })).toBe(true)
  })

  it('blocks bots when desktop.bots is false in governing team policy', () => {
    setTeamBotsFlag(false)

    expect(botsBlockedByTeam()).toBe(true)
    expect(areHostBotsEnabled({ botsEnabled: true })).toBe(false)
    expect(() => assertTeamAllowsBots()).toThrow(BotsDisabledError)
    expect(() => assertTeamAllowsBots()).toThrow(BOTS_BLOCKED_BY_TEAM)
    expect(() => assertHostBotsEnabled({ botsEnabled: true })).toThrow(BOTS_BLOCKED_BY_TEAM)
  })
})
