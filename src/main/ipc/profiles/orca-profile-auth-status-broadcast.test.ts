import { expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession,
  onTeamFeatureBlockChanged,
  isTeamFeatureBlocked
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../../orca-profiles/managed-policy/managed-policy-state'
import { broadcastTeamPolicyChanges } from './orca-profile-auth-status-broadcast'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

it('notifies the runtime cloud voice listener when managed offline grace expires', async () => {
  vi.useFakeTimers({ now: 10_000 })
  setManagedPolicyStateForTests({
    status: 'active',
    policy: { requireSignIn: true, offlineGraceHours: 1, source: 'dev-override' }
  })
  const cloud = { userId: 'u', cloudProfileId: 'c', email: 'u@example.test', linkedAt: 1 }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  initializeActiveTeamProfile('/scope', profile)
  observeActiveTeamSession('/scope', profile.id, {
    identity: cloud,
    accessToken: 'a',
    refreshToken: 'r',
    expiresAt: 20_000,
    capabilities: {
      flags: { [ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice]: true },
      refreshedAt: 10_000
    }
  })
  const blocked: boolean[] = []
  const unsubscribe = onTeamFeatureBlockChanged(ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice, (value) =>
    blocked.push(value)
  )
  try {
    expect(isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice)).toBe(false)
    broadcastTeamPolicyChanges()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 1_500)
    expect(isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice)).toBe(true)
    expect(blocked).toEqual([true])
  } finally {
    unsubscribe()
    resetManagedPolicyStateForTests()
    initializeActiveTeamProfile('/scope', createDefaultLocalOrcaProfile(1))
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})
