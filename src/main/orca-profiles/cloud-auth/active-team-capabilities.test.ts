import { afterEach, expect, it, vi } from 'vitest'
import { setAllWindowBroadcaster } from '../../host/full-window-broadcast-port'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import { broadcastTeamPolicyChanges } from '../../ipc/profiles/orca-profile-auth-status-broadcast'
import {
  captureAgentCliPolicy,
  checkTeamPolicyExpiry,
  getActiveAgentCliPolicy,
  initializeActiveTeamProfile,
  observeActiveTeamProfile,
  observeActiveTeamSession
} from './active-team-capabilities'

afterEach(() => {
  vi.useRealTimers()
})

it('fences a rapid policy reversal synchronously but keeps an unchanged fresh receipt valid', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
  const cloud = { userId: 'u', cloudProfileId: 'c', email: 'u@example.test', linkedAt: 1 }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  initializeActiveTeamProfile('/scope', profile)
  const apply = (agentCliUpdateMode: 'auto' | 'off', receivedAt = 10_000) =>
    observeActiveTeamSession('/scope', profile.id, {
      identity: cloud,
      accessToken: 'a',
      refreshToken: 'r',
      expiresAt: 20_000,
      capabilities: {
        flags: { team_settings: true },
        refreshedAt: 1,
        receivedAt,
        refreshedAtSource: 'server',
        teamPolicy: { orgIds: ['o'], agentCliUpdateMode }
      }
    })
  apply('auto')
  const start = captureAgentCliPolicy()
  apply('auto', 10_100)
  expect(captureAgentCliPolicy()).toBe(start)
  apply('off')
  apply('auto')
  expect(captureAgentCliPolicy().policyGeneration).toBe(start.policyGeneration + 2)
  vi.setSystemTime(1_810_001)
  observeActiveTeamProfile('/scope', profile)
  expect(captureAgentCliPolicy().policyGeneration).toBe(start.policyGeneration + 3)
  expect(getActiveAgentCliPolicy()).toBe('pending')
  checkTeamPolicyExpiry()
  expect(captureAgentCliPolicy().policyGeneration).toBe(start.policyGeneration + 3)
  observeActiveTeamSession('/scope', profile.id, undefined)
  expect(getActiveAgentCliPolicy()).toBe('pending')
  observeActiveTeamProfile('/scope', createDefaultLocalOrcaProfile(1))
  expect(getActiveAgentCliPolicy()).toBe('member')
})

// Nothing else tells the windows: an account that was switched off would keep what it may no longer use.
it("tells the windows once when a renewed sign-in changes a personal account's flag", async () => {
  const cloud = { userId: 'p', cloudProfileId: 'c', email: 'p@example.test', linkedAt: 1 }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  initializeActiveTeamProfile('/personal', profile)
  const renew = async (isOn: boolean, refreshedAt: number) => {
    observeActiveTeamSession('/personal', profile.id, {
      identity: cloud,
      capabilities: { flags: { 'any.flag': isOn }, refreshedAt }
    })
    await Promise.resolve()
  }
  await renew(true, 1)
  const told = vi.fn()
  setAllWindowBroadcaster(told)
  const stop = broadcastTeamPolicyChanges()
  try {
    await renew(true, 2)
    expect(told).toHaveBeenCalledTimes(0)
    await renew(false, 3)
    expect(told).toHaveBeenCalledTimes(1)
  } finally {
    stop()
    setAllWindowBroadcaster(null)
  }
})
