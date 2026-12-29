import { afterEach, expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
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
