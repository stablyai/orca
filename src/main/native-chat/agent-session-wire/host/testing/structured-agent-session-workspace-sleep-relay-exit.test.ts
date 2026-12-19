import { afterEach, expect, it, vi } from 'vitest'
import {
  installProviderRelayRunGate,
  launchRelayedProviderProcess
} from '../../../../provider-relay/app-provider-relays'
import { observeRecordedProviderRelayExit } from '../../../../provider-relay/provider-relay-recorded-exit'
import { installProviderRelayRoute } from '../../../../provider-relay/provider-relay-route'
import { CLAUDE_RELAY_WORK_MARKERS } from '../../../../claude/relay/claude-relay-markers'
import { claudeProviderHandle } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  readPersistedTestAgentSessionStore,
  seedTestAgentSessionRecordStore
} from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { agentSessionRecordFixture } from '../../../testing/agent-session-record-test-fixture'
import type { StructuredAgentSessionHostDeps } from '../structured-agent-session-host-types'
import { daemon, exitedPid, relay, relayed } from './provider-relay-kept-run.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createRestTestRig,
  type RestTestRig
} from './structured-agent-session-rest-test-rig.test-fixture'

let rig: RestTestRig | undefined
afterEach(async () => {
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  await rig?.dispose()
  rig = undefined
})

async function releasedRelay(
  placement: ReturnType<typeof relayed>,
  observeRecordedRelayExit: StructuredAgentSessionHostDeps['observeRecordedRelayExit'] = observeRecordedProviderRelayExit
) {
  const rest = (rig = await createRestTestRig({ observeRecordedRelayExit }))
  const record = agentSessionRecordFixture({
    sessionId: SESSION,
    lastRunPlacement: placement,
    providerHandleChain: [
      {
        linkId: 'original-relay-link',
        mintedAtFence: placement.fence,
        observedAt: HOST_TEST_NOW,
        origin: 'created',
        handle: claudeProviderHandle(HOST_TEST_THREAD, null)
      }
    ]
  })
  await seedTestAgentSessionRecordStore(rest.root, {
    records: [{ ...record, lease: { ...record.lease, runtimeFence: placement.fence + 1 } }]
  })
  await rest.restart()
  return { rest, workspaceId: record.location.workspaceId }
}

it.skipIf(process.platform === 'win32')(
  'refuses sleep when only the released chat’s old relay processes have exited',
  async () => {
    const { rest, workspaceId } = await releasedRelay({
      ...relayed(exitedPid(), exitedPid(), 'sleep-exited-daemon'),
      fence: 4
    })

    expect(await rest.host.sleepWorkspace(workspaceId, true)).toEqual({
      stoppedSessionIds: [],
      failures: [{ sessionId: SESSION, reason: 'stop-unverifiable' }]
    })
    const persisted = await readPersistedTestAgentSessionStore(rest.root)
    expect(persisted.records[SESSION]).toMatchObject({
      lease: { runtimeFence: 5, claimStatus: 'released', deathEvidence: null },
      lastRunPlacement: { fence: 4 }
    })
  }
)

it('refuses sleep when the released chat’s relay outcome was lost', async () => {
  const placement = {
    ...relayed(process.pid, process.pid, 'sleep-outcome-lost-daemon'),
    outcomeLost: true as const
  }
  installGoneRelayRoute(placement)
  const { rest, workspaceId } = await releasedRelay(placement)

  expect(await rest.host.sleepWorkspace(workspaceId, true)).toEqual({
    stoppedSessionIds: [],
    failures: [{ sessionId: SESSION, reason: 'stop-unverifiable' }]
  })
  expect(rest.store.getRecord(SESSION)?.lease.deathEvidence).toBeNull()
})

it('refuses sleep when the released chat’s relay exit cannot be proven', async () => {
  const { rest, workspaceId } = await releasedRelay(
    relayed(process.pid, process.pid, 'sleep-unverified-daemon'),
    async () => 'unknown'
  )
  const before = rest.store.getRecord(SESSION)

  expect(await rest.host.sleepWorkspace(workspaceId, true)).toEqual({
    stoppedSessionIds: [],
    failures: [{ sessionId: SESSION, reason: 'stop-unverifiable' }]
  })
  expect(rest.store.getRecord(SESSION)).toEqual(before)
})

it('refuses sleep when an older daemon returns an empty relay inventory', async () => {
  const placement = relayed(process.pid, process.pid, 'sleep-legacy-daemon')
  const client = daemon(placement.daemon.instance, () => [])
  vi.spyOn(client, 'request').mockResolvedValueOnce({
    daemonInstance: placement.daemon.instance,
    relays: []
  })
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: 'test',
    idleStopMs: () => null
  })
  const { rest, workspaceId } = await releasedRelay(placement)

  expect(await rest.host.sleepWorkspace(workspaceId, true)).toEqual({
    stoppedSessionIds: [],
    failures: [{ sessionId: SESSION, reason: 'stop-unverifiable' }]
  })
  expect(rest.store.getRecord(SESSION)?.lease.deathEvidence).toBeNull()
})

it('refuses sleep when the original daemon reports an exited relay with unproven tree closure', async () => {
  const placement = relayed(process.pid, process.pid, 'sleep-unproven-tree-daemon')
  const client = daemon(placement.daemon.instance, () => [
    {
      ...relay(placement.relayId, { code: 0, signal: null }),
      chatKey: SESSION,
      treeCloseUnproven: true,
      treeCloseRetryable: true
    }
  ])
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: 'test',
    idleStopMs: () => null
  })
  const { rest, workspaceId } = await releasedRelay(placement)

  expect(await observeRecordedProviderRelayExit(rest.store.requireWritableRecord(SESSION))).toBe(
    'kept'
  )
  expect(await rest.host.sleepWorkspace(workspaceId, true)).toEqual({
    stoppedSessionIds: [],
    failures: [{ sessionId: SESSION, reason: 'stop-unverifiable' }]
  })
  expect(rest.store.getRecord(SESSION)?.lease.deathEvidence).toBeNull()
})

async function reserveReplacement(rest: RestTestRig): Promise<void> {
  const { sessionId, location, provider, accountHome, lease } =
    rest.store.requireWritableRecord(SESSION)
  const callerKey = 'client-1'
  const operationId = hostTestOperationId()
  await rest.store.reserveOwner({
    sessionId,
    location,
    provider,
    accountHome,
    expectedFence: lease.runtimeFence,
    probe: { outcome: 'reservation-unused' },
    spawnToken: 'replacement-token',
    claimKeyId: 'key-1',
    handoffOperationId: operationId,
    operation: {
      callerKey,
      operationId,
      fingerprint: 'reserve'
    },
    now: HOST_TEST_NOW
  })
}

/** A reachable daemon that authoritatively reports the recorded relay gone (its listing is empty). */
function installGoneRelayRoute(placement: ReturnType<typeof relayed>): void {
  const client = daemon(placement.daemon.instance, () => [])
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: 'test',
    idleStopMs: () => null
  })
}

async function rebindWithUnreachableRelay(rest: RestTestRig): Promise<void> {
  installProviderRelayRunGate(async () => 'unknown')
  rest.adapter.acquire.mockImplementationOnce(async () => {
    await launchRelayedProviderProcess(
      { command: 'claude', args: [] },
      { chatKey: SESSION, only: 'reattach', markers: CLAUDE_RELAY_WORK_MARKERS }
    )
    throw new Error('expected the relay gate to refuse reattachment')
  })
  await rest.host.mutations.rebindKeptAgent(SESSION)
}

it('refuses exit evidence for an older relay after a newer reservation was released without proof', async () => {
  const { rest, workspaceId } = await releasedRelay(
    { ...relayed(process.pid, process.pid, 'sleep-older-daemon'), fence: 4 },
    async () => 'gone'
  )
  await reserveReplacement(rest)
  const released = await rest.store.evictProvenDeadOwner({
    sessionId: SESSION,
    expectedFence: 6,
    probe: { outcome: 'indeterminate', reason: 'replacement never recorded its process identity' },
    now: HOST_TEST_NOW
  })
  expect(released).toMatchObject({
    lease: { runtimeFence: 7, claimStatus: 'released', deathEvidence: null },
    lastRunPlacement: { fence: 4 }
  })

  expect(await rest.host.sleepWorkspace(workspaceId, true)).toEqual({
    stoppedSessionIds: [],
    failures: [{ sessionId: SESSION, reason: 'stop-unverifiable' }]
  })
  expect(rest.store.getRecord(SESSION)).toEqual(released)
})

it('sleeps a released chat after a launch-barrier pre-spawn refusal releases and proves the relay gone', async () => {
  const placement = { ...relayed(process.pid, process.pid, 'sleep-processless-daemon'), fence: 4 }
  installGoneRelayRoute(placement)
  const { rest, workspaceId } = await releasedRelay(placement)
  await rebindWithUnreachableRelay(rest)

  const settled = rest.store.requireWritableRecord(SESSION)
  expect(settled.lease).toMatchObject({
    runtimeFence: 7,
    claimStatus: 'released',
    reservedSpawnToken: null,
    deathEvidence: null
  })
  expect(settled.lastRunPlacement).toMatchObject({ fence: 4, preSpawnRefusedFence: 6 })

  expect(await rest.host.sleepWorkspace(workspaceId, true)).toEqual({
    stoppedSessionIds: [SESSION]
  })
  const persisted = await readPersistedTestAgentSessionStore(rest.root)
  expect(persisted.records[SESSION]).toMatchObject({
    sleptAt: HOST_TEST_NOW,
    lease: {
      runtimeFence: 7,
      claimStatus: 'released',
      deathEvidence: { kind: 'exit-observed', ownerFence: 4, observedAt: HOST_TEST_NOW }
    },
    lastRunPlacement: { fence: 4, rootExited: true, preSpawnRefusedFence: 6 }
  })
})

it('refuses sleep when a second reservation breaks the contiguous proof chain', async () => {
  const placement = { ...relayed(process.pid, process.pid, 'sleep-repeat-daemon'), fence: 4 }
  installGoneRelayRoute(placement)
  const { rest, workspaceId } = await releasedRelay(placement)
  await rebindWithUnreachableRelay(rest)
  // A second refusal cannot carry the contiguous proof forward: the gap is no longer one reservation.
  await rebindWithUnreachableRelay(rest)

  expect(await rest.host.sleepWorkspace(workspaceId, true)).toEqual({
    stoppedSessionIds: [],
    failures: [{ sessionId: SESSION, reason: 'stop-unverifiable' }]
  })
})

it('discards exit proof if a new owner reserves the lease during the observation', async () => {
  const { rest, workspaceId } = await releasedRelay(
    { ...relayed(process.pid, process.pid, 'sleep-superseded-daemon'), fence: 6 },
    async () => {
      await reserveReplacement(rest)
      return 'gone'
    }
  )

  expect((await rest.host.sleepWorkspace(workspaceId, true)).stoppedSessionIds).toEqual([])
  const record = rest.store.requireWritableRecord(SESSION)
  expect(record.sleptAt).toBeUndefined()
  expect(record.lease).toMatchObject({
    runtimeFence: 8,
    claimStatus: 'reserved',
    deathEvidence: null
  })
})
