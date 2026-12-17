import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { AgentAwakeService } from './agent-awake-service'
import { isKeepAwakeBlockedByTeam } from './keep-awake-team-policy'

const ROOT = '/orca-keep-awake-policy-test'

function setTeamKeepAwakeFlag(allowed: boolean | undefined): void {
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
        ...(allowed === undefined ? {} : { [ORCA_CLOUD_TEAM_POLICY_FLAGS.keepAwake]: allowed })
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

describe('keep-awake-team-policy', () => {
  it('defaults to allowed when no policy or unset flag is present', () => {
    expect(isKeepAwakeBlockedByTeam()).toBe(false)

    setTeamKeepAwakeFlag(undefined)
    expect(isKeepAwakeBlockedByTeam()).toBe(false)

    setTeamKeepAwakeFlag(true)
    expect(isKeepAwakeBlockedByTeam()).toBe(false)
  })

  it('blocks keep-awake when desktop.keepAwake is false and reconciles AgentAwakeService live', () => {
    setTeamKeepAwakeFlag(false)
    expect(isKeepAwakeBlockedByTeam()).toBe(true)

    let started = false
    const blocker = {
      start: vi.fn(() => {
        started = true
        return 1
      }),
      stop: vi.fn(() => {
        started = false
      }),
      isStarted: vi.fn(() => started)
    }
    const assertion = { start: vi.fn(() => false), stop: vi.fn(), dispose: vi.fn() }
    const service = new AgentAwakeService({
      blocker,
      macosAssertion: assertion,
      windowsAssertion: assertion,
      linuxAssertion: assertion,
      platform: 'win32',
      powerMonitor: null
    })

    service.setMode('on')
    expect(service.getStatus()).toEqual({ mode: 'on', active: true })
    expect(started).toBe(true)

    service.setBlockedByTeam(true)
    expect(service.getStatus()).toEqual({ mode: 'off', active: false })
    expect(started).toBe(false)

    service.setBlockedByTeam(false)
    expect(service.getStatus()).toEqual({ mode: 'on', active: true })
    expect(started).toBe(true)

    service.dispose()
  })
})
