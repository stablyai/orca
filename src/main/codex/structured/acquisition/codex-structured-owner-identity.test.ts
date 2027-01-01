import { expect, it, vi } from 'vitest'
import type { AgentSessionJournalIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import {
  isAgentSessionProcessIdentity,
  type AgentSessionProcessIdentity,
  type AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRunPlacement } from '#shared/agent-session/lifecycle/agent-session-run-placement'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { resolveStructuredSessionRecovery } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-recovery-resolution'
import {
  commitAgentSessionProcessIdentity,
  renewAgentSessionLease
} from '../../../runtime/agent-session/ownership/agent-session-lease-transitions'
import {
  probeAgentSessionProcessIdentity,
  type AgentSessionProcessProbeDeps
} from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import {
  createStructuredAgentSessionOwnerProbe,
  createStructuredAgentSessionOwnerProbes
} from '../../../runtime/agent-session/ownership/structured-agent-session-owner-probe'
import {
  applyAgentSessionRecordCommand,
  type AgentSessionRecordCommand
} from '../../../runtime/agent-session/records/agent-session-record-command'
import { codexSpawnedProcessIdentity } from './codex-structured-owner-identity'

const BIRTH_MS = 1_735_762_123_000
const NOW = 1_735_762_200_000
const SESSION = 'codex-child-worktree-worker'
const JOURNAL_IDENTITY: AgentSessionJournalIdentity = {
  hostId: LOCAL_EXECUTION_HOST_ID,
  sessionId: SESSION,
  agent: 'codex',
  workspaceId: 'child-worktree-1',
  providerHandle: null
}

function reservedCodexRecord(
  spawnToken: string,
  workspaceKind: 'git-worktree' | 'folder' = 'git-worktree',
  fence = 1
): AgentSessionRecord {
  const base = agentSessionRecordFixture({
    sessionId: SESSION,
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: workspaceKind === 'git-worktree' ? 'child-worktree-1' : 'bot-home-folder',
      workspaceKind
    }
  })
  return {
    ...base,
    lease: {
      ...base.lease,
      runtimeFence: fence,
      handoffStage: 'new-owner-proving',
      claimStatus: 'reserved',
      reservedSpawnToken: spawnToken
    }
  }
}

const relayedPooledLaunch = {
  kind: 'relayed' as const,
  relayId: 'codex-pool-relay',
  daemon: { instance: 'daemon-start-1', pid: 700, startedAtMs: 1_735_760_000_000 },
  workload: 'lease-child-1',
  agentStartTimeMs: BIRTH_MS
}

it('records matching processStartTimeMs and shared flag on lease and placement for fresh child-worktree shared Codex workers', async () => {
  let committed: AgentSessionRecord | undefined
  const spawn = codexSpawnedProcessIdentity(
    {
      identity: JOURNAL_IDENTITY,
      spawnToken: 'spawn-child-1',
      onSpawned: async (process) => {
        committed = commitAgentSessionProcessIdentity({
          record: reservedCodexRecord('spawn-child-1', 'git-worktree'),
          sessionId: SESSION,
          fence: 1,
          process,
          placement: relayedPooledLaunch,
          now: NOW
        })
      }
    },
    { readProcessStartTime: async () => BIRTH_MS },
    () => true
  )

  await spawn.onSpawned(4242)
  const acquired = await spawn.read(4242)

  expect(acquired).toEqual({
    hostId: LOCAL_EXECUTION_HOST_ID,
    pid: 4242,
    processStartTimeMs: BIRTH_MS,
    spawnToken: 'spawn-child-1',
    shared: true
  })
  expect(committed?.lease.ownerProcess).toEqual(acquired)
  expect(agentSessionRunPlacement(committed!)?.kind).toBe('relayed')
  expect(
    agentSessionRunPlacement(committed!)?.kind === 'relayed'
      ? agentSessionRunPlacement(committed!)
      : null
  ).toMatchObject({
    workload: 'lease-child-1',
    agent: {
      hostId: LOCAL_EXECUTION_HOST_ID,
      pid: 4242,
      processStartTimeMs: BIRTH_MS,
      spawnToken: 'spawn-child-1',
      shared: true
    }
  })
  expect(isAgentSessionProcessIdentity(committed?.lease.ownerProcess)).toBe(true)
  expect(isAgentSessionProcessIdentity({ ...acquired, shared: false })).toBe(false)

  // Non-relayed shared servers still record the live OS start time on the lease owner.
  const directShared = commitAgentSessionProcessIdentity({
    record: reservedCodexRecord('spawn-child-1', 'git-worktree'),
    sessionId: SESSION,
    fence: 1,
    process: acquired,
    now: NOW
  })
  expect(directShared.lease.ownerProcess).toEqual(acquired)
})

it('backfills a null processStartTimeMs from relayed placement on commit and reconciles stale live leases on renewal', () => {
  const nullProcess: AgentSessionProcessIdentity = {
    hostId: LOCAL_EXECUTION_HOST_ID,
    pid: 4242,
    processStartTimeMs: null,
    spawnToken: 'spawn-fallback'
  }
  const committed = commitAgentSessionProcessIdentity({
    record: reservedCodexRecord('spawn-fallback', 'git-worktree'),
    sessionId: SESSION,
    fence: 1,
    process: nullProcess,
    placement: relayedPooledLaunch,
    now: NOW
  })
  expect(committed.lease.ownerProcess).toEqual({
    hostId: LOCAL_EXECUTION_HOST_ID,
    pid: 4242,
    processStartTimeMs: BIRTH_MS,
    spawnToken: 'spawn-fallback',
    shared: true
  })

  // Pre-fix live lease from an earlier build: ownerProcess has null while same-fence placement has birth time.
  const staleLiveRecord: AgentSessionRecord = {
    ...committed,
    lease: {
      ...committed.lease,
      claimStatus: 'live',
      handoffStage: null,
      ownerProcess: {
        hostId: LOCAL_EXECUTION_HOST_ID,
        pid: 4242,
        processStartTimeMs: null,
        spawnToken: 'spawn-fallback'
      }
    }
  }
  const renewed = renewAgentSessionLease({
    record: staleLiveRecord,
    fence: 1,
    childProbe: { outcome: 'identity-matched', matchedOn: ['held-child'] },
    now: NOW + 10_000,
    leaseTtlMs: 180_000
  })
  expect(renewed.lease.ownerProcess).toEqual({
    hostId: LOCAL_EXECUTION_HOST_ID,
    pid: 4242,
    processStartTimeMs: BIRTH_MS,
    spawnToken: 'spawn-fallback',
    shared: true
  })

  // Never copy a start time from a stale fence or a different PID.
  const staleFenceRecord: AgentSessionRecord = {
    ...staleLiveRecord,
    lease: { ...staleLiveRecord.lease, runtimeFence: 2 }
  }
  const renewedStaleFence = renewAgentSessionLease({
    record: staleFenceRecord,
    fence: 2,
    childProbe: { outcome: 'identity-matched', matchedOn: ['held-child'] },
    now: NOW + 10_000,
    leaseTtlMs: 180_000
  })
  expect(renewedStaleFence.lease.ownerProcess?.processStartTimeMs).toBeNull()
})

it('verifies matching shared-server processStartTimeMs and still rejects mismatched or unavailable start times', async () => {
  const spawn = codexSpawnedProcessIdentity(
    { identity: JOURNAL_IDENTITY, spawnToken: 'spawn-verify' },
    { readProcessStartTime: async () => BIRTH_MS },
    () => true
  )
  const sharedOwner = await spawn.read(4242)
  const readEchoedSpawnToken = vi.fn(async () => 'another-chats-token')
  const probeDeps = (observedStartTimeMs: number | null): AgentSessionProcessProbeDeps => ({
    platform: 'darwin',
    isPidPresent: () => true,
    readEchoedSpawnToken,
    readProcess: async () =>
      observedStartTimeMs === null ? null : { startTimeMs: observedStartTimeMs, exited: false }
  })

  expect(
    await probeAgentSessionProcessIdentity({
      identity: sharedOwner,
      deps: probeDeps(BIRTH_MS)
    })
  ).toEqual({ outcome: 'identity-matched', matchedOn: ['process-start-time'] })
  expect(readEchoedSpawnToken).not.toHaveBeenCalled()

  expect(
    await probeAgentSessionProcessIdentity({
      identity: sharedOwner,
      deps: probeDeps(BIRTH_MS - 60_000)
    })
  ).toEqual({ outcome: 'identity-mismatch', field: 'process-start-time' })

  // Genuinely unreadable start time stays consistently null on both lease and placement and fails closed.
  const unavailableSpawn = codexSpawnedProcessIdentity(
    { identity: JOURNAL_IDENTITY, spawnToken: 'spawn-unavailable' },
    { readProcessStartTime: async () => null },
    () => true
  )
  const unavailable = await unavailableSpawn.read(4242)
  expect(unavailable.processStartTimeMs).toBeNull()
  expect(
    await probeAgentSessionProcessIdentity({
      identity: unavailable,
      deps: probeDeps(BIRTH_MS)
    })
  ).toMatchObject({ outcome: 'indeterminate' })
})

it('keeps dedicated current-folder workers unchanged while ensuring single-chat recovery never signals a live shared server', async () => {
  const dedicatedSpawn = codexSpawnedProcessIdentity(
    { identity: JOURNAL_IDENTITY, spawnToken: 'spawn-current' },
    { readProcessStartTime: async () => BIRTH_MS },
    () => false
  )
  const dedicatedOwner = await dedicatedSpawn.read(5151)
  expect(dedicatedOwner).toEqual({
    hostId: LOCAL_EXECUTION_HOST_ID,
    pid: 5151,
    processStartTimeMs: BIRTH_MS,
    spawnToken: 'spawn-current'
  })

  const sharedSpawn = codexSpawnedProcessIdentity(
    { identity: JOURNAL_IDENTITY, spawnToken: 'spawn-shared' },
    { readProcessStartTime: async () => BIRTH_MS },
    () => true
  )
  const sharedOwner = await sharedSpawn.read(6161)

  const recoveringRecord = (owner: AgentSessionProcessIdentity): AgentSessionRecord => {
    const base = reservedCodexRecord(owner.spawnToken, 'git-worktree')
    return {
      ...base,
      lease: {
        ...base.lease,
        claimStatus: 'live',
        handoffStage: 'recovering',
        ownerProcess: owner
      }
    }
  }

  // Owner probe treats a live shared server as indeterminate (never proving a single unheld chat alive),
  // while still propagating proven death (e.g. PID reuse mismatch) so dead shared servers evict cleanly.
  const liveSharedRecord = recoveringRecord(sharedOwner)
  const ownerProbe = createStructuredAgentSessionOwnerProbe(LOCAL_EXECUTION_HOST_ID, async () => ({
    outcome: 'identity-matched',
    matchedOn: ['process-start-time']
  }))
  expect(await ownerProbe(liveSharedRecord)).toMatchObject({ outcome: 'indeterminate' })

  const batchProbe = createStructuredAgentSessionOwnerProbes(LOCAL_EXECUTION_HOST_ID, async () => [
    { outcome: 'identity-matched', matchedOn: ['process-start-time'] }
  ])
  expect((await batchProbe([liveSharedRecord])).get(SESSION)).toMatchObject({
    outcome: 'indeterminate'
  })

  const deadSharedProbe = createStructuredAgentSessionOwnerProbe(
    LOCAL_EXECUTION_HOST_ID,
    async () => ({ outcome: 'identity-mismatch', field: 'process-start-time' })
  )
  expect(await deadSharedProbe(liveSharedRecord)).toEqual({
    outcome: 'identity-mismatch',
    field: 'process-start-time'
  })

  // Defense in depth: even if a custom probe reports identity-matched, recovery never signals a shared server.
  let storedShared = liveSharedRecord
  const stopShared = vi.fn()
  const makeStore = (
    read: () => AgentSessionRecord,
    write: (next: AgentSessionRecord) => void
  ) => ({
    hostId: LOCAL_EXECUTION_HOST_ID,
    getRecord: read,
    updateRecord: async (
      _id: string,
      command: Extract<AgentSessionRecordCommand, { kind: 'release-unproven' }>
    ) => {
      const applied = applyAgentSessionRecordCommand(read(), command)
      write(applied.record)
      return applied.record
    },
    evictProvenDeadOwner: async (
      args: Extract<AgentSessionRecordCommand, { kind: 'evict' }>['args']
    ) => {
      const applied = applyAgentSessionRecordCommand(read(), { kind: 'evict', args })
      write(applied.record)
      return applied.record
    }
  })
  expect(
    await resolveStructuredSessionRecovery(
      {
        store: makeStore(
          () => storedShared,
          (next) => {
            storedShared = next
          }
        ),
        probeRecord: async () => ({
          outcome: 'identity-matched',
          matchedOn: ['process-start-time']
        }),
        now: () => NOW + 1,
        stopOwnerProcess: stopShared,
        delay: async () => {},
        platform: 'darwin'
      },
      SESSION
    )
  ).toBe('resolved')
  expect(stopShared).not.toHaveBeenCalled()
  expect(storedShared.lease).toMatchObject({
    claimStatus: 'released',
    ownerProcess: null,
    deathEvidence: null
  })

  // Control: recovery STILL signals a live dedicated server and evicts it once dead.
  let storedDedicated = recoveringRecord(dedicatedOwner)
  let dedicatedAlive = true
  const stopDedicated = vi.fn(() => {
    dedicatedAlive = false
  })
  expect(
    await resolveStructuredSessionRecovery(
      {
        store: makeStore(
          () => storedDedicated,
          (next) => {
            storedDedicated = next
          }
        ),
        probeRecord: async () =>
          dedicatedAlive
            ? { outcome: 'identity-matched', matchedOn: ['process-start-time'] }
            : { outcome: 'pid-absent' },
        now: () => NOW + 1,
        stopOwnerProcess: stopDedicated,
        delay: async () => {},
        platform: 'darwin'
      },
      SESSION
    )
  ).toBe('resolved')
  expect(stopDedicated).toHaveBeenCalledWith(5151, 'SIGTERM')
  expect(storedDedicated.lease).toMatchObject({
    claimStatus: 'released',
    ownerProcess: null,
    deathEvidence: { kind: 'pid-absent' }
  })
})
