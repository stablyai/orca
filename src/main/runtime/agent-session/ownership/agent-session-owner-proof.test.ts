import { expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  applyAgentSessionOwnerProof,
  launchedAgentSessionAccount,
  launchedRunKey,
  withMovedAccountHome
} from './agent-session-owner-proof'
import {
  isOptionalAgentSessionLaunchedAccount,
  MAX_LAUNCHED_RUN_KEY_CHARS
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  acquiredAgentSessionAccount,
  type ClaudeAccountRecipe
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'

const agyHome = { variable: 'GEMINI_HOME', path: '/home/u/.gemini' }
const orcaHome = { variable: 'GEMINI_HOME', path: '/data/antigravity-agy-chat' }

function record(providerHandleChain: unknown[]): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the two fields the rule reads matter here.
  return { accountHome: agyHome, providerHandleChain } as unknown as AgentSessionRecord
}

function relayedPlacement(
  fence: number,
  relayId: string,
  options: { instance?: string; workload?: string } = {}
): NonNullable<AgentSessionRecord['lastRunPlacement']> {
  return {
    fence,
    kind: 'relayed',
    relayId,
    daemon: { instance: options.instance ?? 'daemon-1', pid: 400, startedAtMs: 1_000 },
    agent: { hostId: 'host-1', pid: 401, processStartTimeMs: 1_001, spawnToken: 'spawn-1' },
    ...(options.workload ? { workload: options.workload } : {})
  }
}

function claudeReservedRecord(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  const baseHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/a/home' }
  return {
    schemaVersion: 2,
    sessionId: 'session-claude',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'git-worktree'
    },
    provider: 'claude',
    providerHandleChain: [],
    accountHome: baseHome,
    lease: {
      sessionId: 'session-claude',
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: 'new-owner-proving',
      provenHandleLinkId: null,
      ownerProcess: {
        hostId: 'host-1',
        pid: 401,
        processStartTimeMs: 1_001,
        spawnToken: 'spawn-1'
      },
      reservedSpawnToken: 'spawn-1',
      leaseDeadlineAt: 10_000,
      lastRenewedAt: 1_000,
      handoffOperationId: null,
      claimKeyId: 'key-1',
      claimStatus: 'reserved',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }
}

it('moves only a chat with no conversation yet; one with history stays where it lives', () => {
  const fresh = record([])
  expect(withMovedAccountHome(fresh, fresh, orcaHome).accountHome).toEqual(orcaHome)
  const started = record([{ handle: { nativeId: 's1' } }])
  expect(withMovedAccountHome(started, started, orcaHome).accountHome).toEqual(agyHome)
  expect(withMovedAccountHome(fresh, fresh, undefined).accountHome).toEqual(agyHome)
})

it('keeps the saved account a launch ran on, in the home it ran in, as a record reads it back', () => {
  const started = record([{ handle: { nativeId: 's1' } }])
  const launched = launchedAgentSessionAccount(started, { fence: 3, launchedAccountId: 'work' })
  expect(launched).toEqual({ fence: 3, accountHome: agyHome, accountId: 'work' })
  const fresh = record([])
  expect(
    launchedAgentSessionAccount(fresh, {
      fence: 4,
      launchedAccountId: 'work',
      movedAccountHome: orcaHome
    })
  ).toEqual({ fence: 4, accountHome: orcaHome, accountId: 'work' })
  expect(isOptionalAgentSessionLaunchedAccount(JSON.parse(JSON.stringify(launched)))).toBe(true)
  // Neither a home nor a saved account: nothing is claimed about where this fence ran.
  expect(launchedAgentSessionAccount(started, { fence: 5 })).toBeUndefined()
})

it('names the saved Claude account a managed launch ran on', () => {
  const profile = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/work/home' }
  const started = record([{ handle: { nativeId: 's1' } }])
  expect(
    launchedAgentSessionAccount(started, {
      fence: 6,
      launchedAccountHome: profile,
      accountAcquisition: { recipe: { route: 'managed', accountId: 'work', home: profile.path } }
    })
  ).toEqual({ fence: 6, accountHome: profile, accountId: 'work' })
  expect(
    launchedAgentSessionAccount(started, {
      fence: 7,
      launchedAccountHome: profile,
      accountAcquisition: { recipe: { route: 'system', home: profile.path, configDir: null } }
    })
  ).toEqual({ fence: 7, accountHome: profile })
})

it('keeps the account a reattached agent launched under, whatever the launch resolved now names', () => {
  const lovecast = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/lovecast/home' }
  const selectedNow = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/other/home' }
  const kept = {
    ...record([{ handle: { nativeId: 's1' } }]),
    launchedAccount: { fence: 8, accountHome: lovecast, accountId: 'lovecast' }
  }
  expect(
    launchedAgentSessionAccount(kept, {
      fence: 10,
      launchedAccountHome: selectedNow,
      reattached: true
    })
  ).toEqual({ fence: 10, accountHome: lovecast, accountId: 'lovecast' })
  // No record of its own launch: nothing is claimed, so its limit is charged to no account.
  expect(
    launchedAgentSessionAccount(record([]), {
      fence: 10,
      launchedAccountHome: selectedNow,
      reattached: true
    })
  ).toBeUndefined()
  expect(
    launchedAgentSessionAccount(kept, { fence: 10, launchedAccountHome: selectedNow })
  ).toEqual({ fence: 10, accountHome: selectedNow })
})

it('verifies runKey on reattach, preserves or clears acquiredAccount, upgrades legacy records, and omits over-cap keys', () => {
  const homeA = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/a/home' }
  const homeB = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/b/home' }
  const recipeA: ClaudeAccountRecipe = { route: 'managed', accountId: 'a', home: homeA.path }
  const recipeB: ClaudeAccountRecipe = { route: 'managed', accountId: 'b', home: homeB.path }

  const launched = applyAgentSessionOwnerProof(
    claudeReservedRecord({ lastRunPlacement: relayedPlacement(1, 'relay-a') }),
    {
      sessionId: 'session-claude',
      fence: 1,
      now: 1_500,
      launchedAccountHome: homeA,
      accountAcquisition: { generation: 'g1', recipe: recipeA }
    },
    30_000
  )
  const expectedRunKey = JSON.stringify(['daemon-1', 'relay-a'])
  expect(launched.launchedAccount).toEqual({
    fence: 1,
    accountHome: homeA,
    accountId: 'a',
    runKey: expectedRunKey
  })
  expect(acquiredAgentSessionAccount(launched)?.recipe).toEqual(recipeA)

  const reattachRecord = (
    base: AgentSessionRecord,
    placement: NonNullable<AgentSessionRecord['lastRunPlacement']>,
    fence: number
  ): AgentSessionRecord => ({
    ...base,
    lastRunPlacement: placement,
    acquiredAccount:
      base.acquiredAccount && typeof base.acquiredAccount === 'object'
        ? { ...base.acquiredAccount, observedThroughFence: fence }
        : base.acquiredAccount,
    lease: {
      ...base.lease,
      runtimeFence: fence,
      handoffStage: 'new-owner-proving',
      claimStatus: 'reserved',
      ownerProcess: {
        hostId: 'host-1',
        pid: 401,
        processStartTimeMs: 1_001,
        spawnToken: `spawn-${fence}`
      },
      reservedSpawnToken: `spawn-${fence}`
    }
  })

  // Matching runKey preserves both launchedAccount and prior acquiredAccount recipe.
  const matched = applyAgentSessionOwnerProof(
    reattachRecord(launched, relayedPlacement(3, 'relay-a'), 3),
    {
      sessionId: 'session-claude',
      fence: 3,
      now: 2_000,
      launchedAccountHome: homeB,
      accountAcquisition: { generation: 'g3', recipe: recipeB },
      reattached: true
    },
    30_000
  )
  expect(matched.launchedAccount).toEqual({
    fence: 3,
    accountHome: homeA,
    accountId: 'a',
    runKey: expectedRunKey
  })
  expect(acquiredAgentSessionAccount(matched)?.recipe).toEqual(recipeA)

  // Mismatched relayId clears both launchedAccount and acquiredAccount.
  const mismatchedRelay = applyAgentSessionOwnerProof(
    reattachRecord(launched, relayedPlacement(4, 'relay-b'), 4),
    {
      sessionId: 'session-claude',
      fence: 4,
      now: 2_500,
      launchedAccountHome: homeB,
      accountAcquisition: { generation: 'g4', recipe: recipeB },
      reattached: true
    },
    30_000
  )
  expect(mismatchedRelay.launchedAccount).toBeUndefined()
  expect(mismatchedRelay.acquiredAccount).toBeUndefined()

  // Mismatched pooled workload on the same relayId also clears attribution.
  const pooled = applyAgentSessionOwnerProof(
    claudeReservedRecord({
      lastRunPlacement: relayedPlacement(1, 'relay-shared', { workload: 'wl-a' })
    }),
    {
      sessionId: 'session-claude',
      fence: 1,
      now: 1_500,
      launchedAccountHome: homeA,
      accountAcquisition: { generation: 'g1', recipe: recipeA }
    },
    30_000
  )
  const mismatchedWorkload = applyAgentSessionOwnerProof(
    reattachRecord(pooled, relayedPlacement(3, 'relay-shared', { workload: 'wl-b' }), 3),
    {
      sessionId: 'session-claude',
      fence: 3,
      now: 2_000,
      launchedAccountHome: homeB,
      accountAcquisition: { generation: 'g3', recipe: recipeB },
      reattached: true
    },
    30_000
  )
  expect(mismatchedWorkload.launchedAccount).toBeUndefined()
  expect(mismatchedWorkload.acquiredAccount).toBeUndefined()

  // Direct child attribution is rejected when a replacement relayed child reattaches.
  const direct = applyAgentSessionOwnerProof(
    claudeReservedRecord({ lastRunPlacement: { fence: 1, kind: 'direct' } }),
    {
      sessionId: 'session-claude',
      fence: 1,
      now: 1_500,
      launchedAccountHome: homeA
    },
    30_000
  )
  expect(direct.launchedAccount?.runKey).toBe('direct')
  const directToRelayed = applyAgentSessionOwnerProof(
    reattachRecord(direct, relayedPlacement(3, 'relay-b'), 3),
    {
      sessionId: 'session-claude',
      fence: 3,
      now: 2_000,
      launchedAccountHome: homeB,
      reattached: true
    },
    30_000
  )
  expect(directToRelayed.launchedAccount).toBeUndefined()

  // Legacy keyless launchedAccount upgrades cleanly with runKey on reattach.
  const legacy: AgentSessionRecord = {
    ...launched,
    launchedAccount: { fence: 1, accountHome: homeA, accountId: 'a' }
  }
  const upgraded = applyAgentSessionOwnerProof(
    reattachRecord(legacy, relayedPlacement(3, 'relay-a'), 3),
    {
      sessionId: 'session-claude',
      fence: 3,
      now: 2_000,
      launchedAccountHome: homeB,
      accountAcquisition: { generation: 'g3', recipe: recipeB },
      reattached: true
    },
    30_000
  )
  expect(upgraded.launchedAccount).toEqual({
    fence: 3,
    accountHome: homeA,
    accountId: 'a',
    runKey: expectedRunKey
  })
  expect(acquiredAgentSessionAccount(upgraded)?.recipe).toEqual(recipeA)

  // Over-cap serialized runKey is omitted at write time so it never invalidates a valid record.
  const escapedSegment = '"'.repeat(256)
  const overCapPlacement = relayedPlacement(1, escapedSegment, {
    instance: escapedSegment,
    workload: escapedSegment
  })
  expect(launchedRunKey({ lastRunPlacement: overCapPlacement }, 1)).toBeUndefined()
  const overCapRecord = applyAgentSessionOwnerProof(
    claudeReservedRecord({ lastRunPlacement: overCapPlacement }),
    {
      sessionId: 'session-claude',
      fence: 1,
      now: 1_500,
      launchedAccountHome: homeA
    },
    30_000
  )
  expect(overCapRecord.launchedAccount).toEqual({ fence: 1, accountHome: homeA })
  expect(isOptionalAgentSessionLaunchedAccount(overCapRecord.launchedAccount)).toBe(true)
  expect(
    isOptionalAgentSessionLaunchedAccount({
      fence: 1,
      accountHome: homeA,
      runKey: 'x'.repeat(MAX_LAUNCHED_RUN_KEY_CHARS + 1)
    })
  ).toBe(false)
})
