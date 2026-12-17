import {
  forgetListedProviderRelayChat,
  forgetProviderRelayRunVerdict,
  registerReattachableProviderRelayAgent
} from '../../../../provider-relay/provider-relay-launch-inventory'
import { installProviderRelayRoute } from '../../../../provider-relay/provider-relay-route'
import { noteProviderRelayRunPlacement } from '../../../../provider-relay/provider-relay-run-placements'
import { registerPooledProviderRelayChat } from '../../../../provider-relay/provider-relay-pooled-chats'
import { beginStructuredAgentSessionHandover } from '../../delivery/structured-agent-session-handing-over'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { once } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../../../../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../../../../daemon/protocol/daemon-provider-relay-protocol'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionRecordCommand,
  AgentSessionRecordCommandResult
} from '../../../../runtime/agent-session/records/agent-session-record-command'
import { readProcessStartTimeMs } from '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import {
  INSTANCE,
  SESSION,
  chat,
  daemon,
  exitedPid,
  identity,
  liveAgent,
  relay,
  relayed
} from './provider-relay-kept-run.test-fixture'

// Only a run's placement and its own daemon start decide whether its agent may still run: a held
// approval survives any late or partial listing, and nothing but that start's word (or both its
// daemon and agent proven gone) ever settles it.

async function fresh(clients: DaemonClient[]) {
  vi.resetModules()
  const relays = await import('../../../../provider-relay/app-provider-relays')
  relays.registerReattachableProviderRelayAgent('codex-test', { provider: 'codex' })
  relays.installProviderRelayRoute({
    current: async () => clients[0] ?? null,
    all: async () => clients,
    appVersion: 'test',
    idleStopMs: () => null
  })
  return relays
}

beforeEach(() => {
  vi.restoreAllMocks()
})

it.skipIf(process.platform === 'win32')(
  "a relayed run is kept or gone by its own daemon start's listing, never another daemon's",
  async () => {
    let listing: ProviderRelayInfo[] = [relay('r-1')]
    // Another daemon start lists an older relay for the same chat; it must never decide or reattach.
    const other = daemon('daemon-start-b', () => [relay('r-old')])
    const relays = await fresh([other, daemon(INSTANCE, () => listing)])
    const record = chat(relayed(1, 1))
    expect(await relays.providerRelayRunLiveness(record)).toBe('kept')
    expect(relays.keptRunningProviderRelayPid(SESSION)).toBe(process.pid)
    listing = [relay('r-1', { code: 0, signal: null })]
    expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
    expect(relays.keptRunningProviderRelayPid(SESSION)).toBeNull()
  }
)

it.skipIf(process.platform === 'win32')(
  'an observe-only ask reads the listing without ending any relay or recording anything',
  async () => {
    // Another build's agent, which this build can't reattach, sits beside the chat's kept relay.
    const requests: string[] = []
    const newer = { ...relay('r-newer'), chatKey: 'other-chat', agent: 'agent-of-a-newer-build' }
    const relays = await fresh([daemon(INSTANCE, () => [relay('r-1'), newer], requests)])
    const record = chat(relayed(1, 1))
    expect(await relays.providerRelayRunLiveness(record, { observe: true })).toBe('kept')
    expect(requests.filter((type) => type !== 'relayList')).toEqual([])
    expect(relays.keptRunningProviderRelayPid(SESSION)).toBeNull()
    expect(relays.providerRelayRunUnknown(SESSION)).toBe(false)
    // The chat's own ask acts on the same listing once: it ends the relay it can't reattach.
    expect(await relays.providerRelayRunLiveness(record)).toBe('kept')
    expect(requests.filter((type) => type !== 'relayList')).toEqual(['relayClose'])
    expect(relays.keptRunningProviderRelayPid(SESSION)).toBe(process.pid)
  }
)

it.skipIf(process.platform === 'win32')(
  'a run that started in the app, or has no placement, is gone without asking any daemon',
  async () => {
    // This daemon never answers: a direct run must not wait on it (the test's timeout would).
    const relays = await fresh([daemon(INSTANCE, () => null)])
    expect(await relays.providerRelayRunLiveness(chat({ fence: 3, kind: 'direct' }))).toBe('gone')
    expect(await relays.providerRelayRunLiveness(chat())).toBe('gone')
    // A malformed placement reads as none, never as kept.
    expect(await relays.providerRelayRunLiveness(chat({ fence: 3, kind: 'relayed' }))).toBe('gone')
  }
)

it.skipIf(process.platform === 'win32')(
  'an unanswered listing is unknown, and a later ask hears the answer instead of a cached timeout',
  async () => {
    let answers = false
    const relays = await fresh([daemon(INSTANCE, () => (answers ? [relay('r-1')] : 'busy'))])
    // Its agent still runs, so a refused listing can't end the run.
    const { pid, agent } = liveAgent()
    const record = chat(relayed(process.pid, pid))
    expect(await relays.providerRelayRunLiveness(record)).toBe('unknown')
    expect(relays.providerRelayKeptFromLastRun(SESSION)).toBe(true)
    answers = true
    expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('kept')
    agent.kill('SIGKILL')
  }
)

it.skipIf(process.platform !== 'linux')(
  'concurrent asks for one kept agent never lose the spawn token it carries',
  async () => {
    const { pid, agent } = liveAgent()
    const relays = await fresh([daemon(INSTANCE, () => [{ ...relay('r-1'), pid }])])
    const record = chat(relayed(process.pid, pid))
    // One ask is still reading the token back when the other answers kept.
    expect(
      await Promise.all([
        relays.providerRelayRunLiveness(record),
        relays.providerRelayRunLiveness(record, { fresh: true })
      ])
    ).toEqual(['kept', 'kept'])
    expect(relays.keptProviderRelaySpawnToken(SESSION)).toBe('kept-agent-token')
    expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('kept')
    expect(relays.keptProviderRelaySpawnToken(SESSION)).toBe('kept-agent-token')
    agent.kill('SIGKILL')
  }
)

it.skipIf(process.platform === 'win32')(
  'with its daemon start unreachable, a run is gone only once its daemon and agent are both proven gone',
  async () => {
    // No client speaks for this start: its endpoint may be gone while the daemon still runs.
    const relays = await fresh([daemon('daemon-start-b', () => [])])
    const { pid, agent } = liveAgent()
    // Its agent still runs (its own token reads back): it may still write.
    expect(await relays.providerRelayRunLiveness(chat(relayed(exitedPid(), pid)))).toBe('unknown')
    // Its daemon still runs (same pid and start time), though its agent is gone: it may hold the run.
    const startedAtMs = await readProcessStartTimeMs(pid)
    const daemonAlive = {
      ...relayed(pid, exitedPid()),
      // Its own start: a start names one daemon process, so its proof is shared only within it.
      daemon: { instance: 'daemon-start-alive', pid, startedAtMs: startedAtMs ?? 1 }
    }
    expect(startedAtMs).not.toBeNull()
    expect(await relays.providerRelayRunLiveness(chat(daemonAlive))).toBe('unknown')
    agent.kill('SIGKILL')
    const goneRun = relayed(exitedPid(), exitedPid(), 'daemon-start-gone')
    expect(await relays.providerRelayRunLiveness(chat(goneRun))).toBe('gone')
  }
)

it('owner release keeps the run placement; only the next run replaces it', async () => {
  const { commitAgentSessionProcessIdentity, releaseUnprovenAgentSessionOwner } =
    await import('../../../../runtime/agent-session/ownership/agent-session-lease-transitions')
  const { agentSessionRunPlacement } =
    await import('../../../../../shared/agent-session/lifecycle/agent-session-run-placement')
  const reserved = {
    sessionId: SESSION,
    lease: {
      runtimeFence: 3,
      claimStatus: 'reserved',
      ownerProcess: null,
      reservedSpawnToken: 'kept-agent-token',
      handoffStage: 'new-owner-proving'
    }
  }
  const committed = commitAgentSessionProcessIdentity({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commit reads only these lease fields
    record: reserved as never,
    sessionId: SESSION,
    fence: 3,
    process: identity(42),
    placement: {
      kind: 'relayed',
      relayId: 'r-1',
      daemon: { instance: INSTANCE, pid: 7, startedAtMs: 1 }
    },
    now: 1
  })
  const placement = agentSessionRunPlacement(committed)
  expect(placement).toEqual(relayed(7, 42))
  const released = releaseUnprovenAgentSessionOwner({
    record: { ...committed, lease: { ...committed.lease, handoffStage: 'recovering' } },
    expectedFence: 3,
    now: 2
  })
  expect(released.lease.ownerProcess).toBeNull()
  expect(agentSessionRunPlacement(released)).toEqual(placement)
})

async function liveRelayedRecord(
  daemon: { pid: number; startedAtMs: number },
  options?: { agentPid?: number; relayId?: string; workload?: string }
): Promise<AgentSessionRecord> {
  const { commitAgentSessionProcessIdentity } =
    await import('../../../../runtime/agent-session/ownership/agent-session-lease-transitions')
  const committed = commitAgentSessionProcessIdentity({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: commit reads only sessionId/provider/location/lease fields
    record: {
      sessionId: SESSION,
      provider: 'codex',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'w',
        workspaceKind: 'folder'
      },
      providerHandleChain: [],
      lease: {
        sessionId: SESSION,
        runtimeKind: 'native',
        runtimeFence: 3,
        handoffStage: 'new-owner-proving',
        provenHandleLinkId: null,
        ownerProcess: null,
        reservedSpawnToken: 'kept-agent-token',
        leaseDeadlineAt: 10,
        lastRenewedAt: 1,
        handoffOperationId: null,
        claimKeyId: 'k1',
        claimStatus: 'reserved',
        unreconciled: false,
        deathEvidence: null
      }
    } as never,
    sessionId: SESSION,
    fence: 3,
    process: identity(options?.agentPid ?? exitedPid()),
    placement: {
      kind: 'relayed',
      relayId: options?.relayId ?? 'r-evicted',
      daemon: { instance: 'daemon-start-alive', ...daemon },
      ...(options?.workload ? { workload: options.workload } : {})
    },
    now: 2
  })
  return {
    ...committed,
    lease: { ...committed.lease, claimStatus: 'live' as const, handoffStage: null }
  }
}

it.skipIf(process.platform === 'win32')(
  'a proven-exited relayed run settles as gone (and releases ownership) while its old daemon is unreachable, respecting delete/pooled guards',
  async () => {
    const { evictAgentSessionOwner, reserveAgentSessionOwner } =
      await import('../../../../runtime/agent-session/ownership/agent-session-lease-transitions')
    const { releaseAgentSessionOwnerAfterSurfaceClose } =
      await import('../../../../runtime/agent-session/ownership/agent-session-surface-release-transition')
    const { applyAgentSessionRecordCommand } =
      await import('../../../../runtime/agent-session/records/agent-session-record-command')
    const { agentSessionConversationView } =
      await import('../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view')

    const relays = await fresh([daemon('daemon-start-b', () => [])])
    const ownership = await import('../../../../provider-relay/provider-relay-ownership')
    const stopTracking = ownership.trackManagedProviderRelayOwnership()
    const { pid: liveDaemonPid, agent: liveDaemon } = liveAgent()
    try {
      const startedAtMs = await readProcessStartTimeMs(liveDaemonPid)
      expect(startedAtMs).not.toBeNull()
      const daemonInfo = { pid: liveDaemonPid, startedAtMs: startedAtMs! }
      const live = await liveRelayedRecord(daemonInfo)

      const evicted = releaseAgentSessionOwnerAfterSurfaceClose({
        record: live,
        expectedFence: 3,
        now: 3,
        evictedIdle: true
      })
      // Concurrent asks (including observe) and unknown->gone both settle observation-only retention.
      expect(
        await Promise.all([
          relays.providerRelayRunLiveness(evicted, { fresh: true, observe: true }),
          relays.providerRelayRunLiveness(evicted, { fresh: true })
        ])
      ).toEqual(['gone', 'gone'])
      expect(ownership.providerRelayStartsCovered(new Set())).toBe(true)

      const unstampedBeforeGone = {
        ...evicted,
        lastRunPlacement: { ...evicted.lastRunPlacement!, rootExited: undefined }
      }
      expect(await relays.providerRelayRunLiveness(unstampedBeforeGone, { fresh: true })).toBe(
        'unknown'
      )
      expect(ownership.providerRelayStartsCovered(new Set())).toBe(false)
      expect(await relays.providerRelayRunLiveness(evicted, { fresh: true })).toBe('gone')
      expect(ownership.providerRelayStartsCovered(new Set())).toBe(true)

      // Preexisting ownership retention (spawn or unproven delete check) is preserved while daemon lives.
      expect(
        await relays.providerRelayRunLiveness(evicted, { fresh: true, requireTreeCloseProof: true })
      ).toBe('unknown')
      expect(await relays.providerRelayRunLiveness(evicted, { fresh: true })).toBe('gone')
      expect(ownership.providerRelayStartsCovered(new Set())).toBe(false)
      ownership.settleProviderRelay('daemon-start-alive', 'r-evicted')
      expect(ownership.providerRelayStartsCovered(new Set())).toBe(true)

      expect(
        await relays.providerRelayRunLiveness(agentSessionConversationView(evicted), {
          fresh: true
        })
      ).toBe('gone')

      // rootExited persists across reserveAgentSessionOwner even after lease.deathEvidence clears.
      const reservedNext = reserveAgentSessionOwner({
        record: evicted,
        expectedFence: 4,
        probe: { outcome: 'reservation-unused' },
        reservation: {
          spawnToken: 'next-token',
          claimKeyId: 'k1',
          handoffOperationId: 'op-next',
          leaseTtlMs: 10_000,
          now: 4
        }
      }).record
      expect(reservedNext.lease.deathEvidence).toBeNull()
      expect(await relays.providerRelayRunLiveness(reservedNext, { fresh: true })).toBe('gone')

      // kill-delivered stays unknown until exit-observed upgrades it; pid-absent eviction proves exit.
      const killed = releaseAgentSessionOwnerAfterSurfaceClose({
        record: live,
        expectedFence: 3,
        now: 3,
        deathEvidenceKind: 'kill-delivered'
      })
      expect(await relays.providerRelayRunLiveness(killed, { fresh: true })).toBe('unknown')
      const upgraded = applyAgentSessionRecordCommand(killed, {
        kind: 'exit-observed',
        fence: 3,
        observedAt: 4
      }).record
      expect(await relays.providerRelayRunLiveness(upgraded, { fresh: true })).toBe('gone')

      const probedOut = evictAgentSessionOwner({
        record: { ...live, lease: { ...live.lease, handoffStage: 'recovering' } },
        expectedFence: 3,
        probe: { outcome: 'pid-absent' },
        now: 5
      })
      expect(await relays.providerRelayRunLiveness(probedOut, { fresh: true })).toBe('gone')

      // Pooled workloads settle when their shared server PID is proven dead (except under delete's
      // requireTreeCloseProof), stay unknown while their shared server PID is live, and unstamped
      // pre-upgrade exit-observed non-pooled records stay unknown.
      const pooledDeadServer = releaseAgentSessionOwnerAfterSurfaceClose({
        record: await liveRelayedRecord(daemonInfo, { workload: 'lease-1' }),
        expectedFence: 3,
        now: 3
      })
      expect(await relays.providerRelayRunLiveness(pooledDeadServer, { fresh: true })).toBe('gone')
      expect(
        await relays.providerRelayRunLiveness(pooledDeadServer, {
          fresh: true,
          requireTreeCloseProof: true
        })
      ).toBe('unknown')
      const pooledLiveServer = releaseAgentSessionOwnerAfterSurfaceClose({
        record: await liveRelayedRecord(daemonInfo, {
          agentPid: liveDaemonPid,
          workload: 'lease-live'
        }),
        expectedFence: 3,
        now: 3
      })
      expect(await relays.providerRelayRunLiveness(pooledLiveServer, { fresh: true })).toBe(
        'unknown'
      )
      const unstampedLegacy = {
        ...evicted,
        lastRunPlacement: { ...evicted.lastRunPlacement!, rootExited: undefined }
      }
      expect(await relays.providerRelayRunLiveness(unstampedLegacy, { fresh: true })).toBe(
        'unknown'
      )
    } finally {
      stopTracking()
      liveDaemon.kill('SIGKILL')
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'a live agent or lost-relay outcome stays unknown while its daemon is unreachable, while requested-close hostFault settles',
  async () => {
    const { releaseAgentSessionOwnerAfterSurfaceClose } =
      await import('../../../../runtime/agent-session/ownership/agent-session-surface-release-transition')
    const { applyAgentSessionRecordCommand } =
      await import('../../../../runtime/agent-session/records/agent-session-record-command')
    const { releaseExitedStructuredAgentSessionOwner } =
      await import('../structured-agent-session-lease-release')
    const { agentSessionFailureFact } =
      await import('../../../../../shared/agent-session/failures/agent-session-failure')
    const { createStructuredAgentSessionLifecycleDelivery } =
      await import('../../../../runtime/agent-session/lifecycle/structured-agent-session-lifecycle-delivery')
    const { StructuredAgentSessionEventRecovery } =
      await import('../../termination/structured-agent-session-event-recovery')
    const { joinStructuredAgentSessionChildClose } =
      await import('../../termination/structured-agent-session-child-close')

    const relays = await fresh([daemon('daemon-start-b', () => [])])
    const { pid: liveDaemonPid, agent: liveDaemon } = liveAgent()
    const { pid: stillRunningPid, agent: stillRunning } = liveAgent()
    try {
      const startedAtMs = await readProcessStartTimeMs(liveDaemonPid)
      expect(startedAtMs).not.toBeNull()
      const daemonInfo = { pid: liveDaemonPid, startedAtMs: startedAtMs! }

      // Even if rootExited is stamped, a live OS agent process stays unknown.
      const runningLive = await liveRelayedRecord(daemonInfo, {
        agentPid: stillRunningPid,
        relayId: 'r-still-running'
      })
      const stampedRunning = releaseAgentSessionOwnerAfterSurfaceClose({
        record: runningLive,
        expectedFence: 3,
        now: 3
      })
      expect(await relays.providerRelayRunLiveness(stampedRunning, { fresh: true })).toBe('unknown')

      // Requested-close hostFault (Codex/ACP idle evict) stamps rootExited; outcomeLost stamps outcomeLost.
      const exitedLive = await liveRelayedRecord(daemonInfo)
      let storedRecord: AgentSessionRecord = exitedLive
      const store = {
        getRecord: () => storedRecord,
        requireWritableRecord: () => storedRecord,
        updateRecord: async <C extends AgentSessionRecordCommand>(
          _id: string,
          command: C
        ): Promise<AgentSessionRecordCommandResult<C>> => {
          const applied = applyAgentSessionRecordCommand(storedRecord, command)
          storedRecord = applied.record
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyAgentSessionRecordCommand returns the discriminated result for C.
          return applied.result as AgentSessionRecordCommandResult<C>
        }
      }
      const logger = { warn: () => {}, error: () => {} }
      await releaseExitedStructuredAgentSessionOwner(
        { store, now: () => 3, logger },
        SESSION,
        3,
        { expected: true, reason: 'closed by Orca', failure: agentSessionFailureFact('hostFault') },
        3
      )
      expect(storedRecord.lastRunPlacement).toMatchObject({ rootExited: true })
      expect(await relays.providerRelayRunLiveness(storedRecord, { fresh: true })).toBe('gone')

      storedRecord = exitedLive
      await releaseExitedStructuredAgentSessionOwner(
        { store, now: () => 3, logger },
        SESSION,
        3,
        {
          expected: false,
          reason: 'relay connection lost',
          failure: agentSessionFailureFact('hostFault'),
          outcomeLost: true
        },
        3
      )
      expect(storedRecord.lastRunPlacement).toMatchObject({ outcomeLost: true })
      expect(await relays.providerRelayRunLiveness(storedRecord, { fresh: true })).toBe('unknown')

      // Deferred unexpected-exit with outcomeLost behind a slow recoveryChain must still prevent a
      // concurrent host close (that gets no observeClose evidence) from stamping rootExited.
      storedRecord = exitedLive
      const blocker = Promise.withResolvers<void>()
      const child = { fence: 3, generation: 'gen-1', phase: 'ready' as const }
      const sessions = new Map([[SESSION, { child }]])
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: noteLost reads only sessions.get(id).child
      const recovery = new StructuredAgentSessionEventRecovery({ sessions } as never)
      const delivery = createStructuredAgentSessionLifecycleDelivery({
        noteOutcomeLost: (event) => recovery.noteLost(event),
        handle: async (event) => {
          if (event.sessionId === 'other-session') {
            await blocker.promise
          }
        },
        logger,
        drainObservedExits: async () => {}
      })
      delivery.deliver({
        type: 'ended',
        sessionId: 'other-session',
        fence: 1,
        acquisitionGeneration: 'gen-other',
        cause: 'unexpected-exit',
        reason: 'blocking recoveryChain'
      })
      delivery.deliver({
        type: 'ended',
        sessionId: SESSION,
        fence: 3,
        acquisitionGeneration: 'gen-1',
        cause: 'unexpected-exit',
        reason: 'relay connection lost',
        outcomeLost: true
      })
      await joinStructuredAgentSessionChildClose(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: joinStructuredAgentSessionChildClose reads only deps.store/adapter/logger and endExitedChild
        {
          deps: {
            store,
            logger,
            adapter: { closeSession: async () => true }
          },
          endExitedChild: async (_id, _child, exit) => {
            await releaseExitedStructuredAgentSessionOwner(
              { store, now: () => 3, logger },
              SESSION,
              3,
              exit,
              3
            )
          }
        } as never,
        SESSION,
        child
      )
      blocker.resolve()
      await delivery.drain()
      expect(storedRecord.lastRunPlacement).toMatchObject({ outcomeLost: true })
      expect(storedRecord.lastRunPlacement).not.toMatchObject({ rootExited: true })
      expect(await relays.providerRelayRunLiveness(storedRecord, { fresh: true })).toBe('unknown')
    } finally {
      stillRunning.kill('SIGKILL')
      liveDaemon.kill('SIGKILL')
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'a send to a chat held as unknown settles its gone run once, at the current fence, then starts fresh',
  async () => {
    const { pid, agent } = liveAgent()
    // No client speaks for the run's daemon start, which is gone; its agent outlives it a while.
    const relays = await fresh([daemon('daemon-start-b', () => [])])
    const record = chat(relayed(exitedPid(), pid))
    expect(await relays.providerRelayRunLiveness(record)).toBe('unknown')
    const { StructuredAgentSessionKeptOpens } =
      await import('../../delivery/structured-agent-session-kept-open-reconciler')
    const session = { child: null, journal: { cursor: () => ({ epoch: 'e', sequence: 5 }) } }
    const settle = vi.fn(async (_id: string, _open: unknown, _fence: number, _since: number) => {})
    const opens = new StructuredAgentSessionKeptOpens({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reconciler reads only child and journal.cursor
      sessions: new Map([[SESSION, session]]) as never,
      serialize: (_id, task) => task(),
      trackStart: (start) => start,
      record: () => record,
      // A send's reservation already moved the fence; writes go at the current one.
      fence: () => 4,
      settle,
      logger: { warn: () => {} }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reconciler reads only child and journal.cursor
    opens.adopted(SESSION, session as never)
    const launch = () =>
      relays.launchRelayedProviderProcess(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused or proven-gone launch reads no launch field
        {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused or proven-gone launch reads only chatKey
        { chatKey: SESSION } as never
      )
    await expect(launch()).rejects.toThrow('agent_kept_running_unreachable')
    expect(settle).not.toHaveBeenCalled()
    const exited = once(agent, 'exit')
    agent.kill('SIGKILL')
    await exited
    await expect(launch()).resolves.toBeNull()
    expect(settle).toHaveBeenCalledTimes(1)
    expect(settle).toHaveBeenCalledWith(SESSION, session, 4, 6)
    // The run stays gone: a later start in the same outage is neither refused nor settled again.
    await expect(launch()).resolves.toBeNull()
    expect(settle).toHaveBeenCalledTimes(1)
    opens.dispose()
  }
)

// A launch reattach whose kept agent ended since must end as gone (its cut turn gets its offer),
// never quietly start a new agent in its place.
it.skipIf(process.platform === 'win32')(
  'a launch reattach whose kept agent is gone ends as gone instead of starting a new agent',
  async () => {
    const spawned: string[] = []
    const current = daemon(INSTANCE, () => [])
    const relays = await fresh([current])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the spy keeps the fake's other members
    const client = current as unknown as { request: (type: string) => Promise<unknown> }
    const request = client.request
    client.request = (type) => {
      spawned.push(type)
      return request(type)
    }
    relays.installProviderRelayRunGate(async () => 'gone')
    const launch = relays.withProviderRelayRebind(SESSION, () =>
      relays.launchRelayedProviderProcess(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an ended rebind reads no launch field
        {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an ended rebind reads only chatKey
        { chatKey: SESSION } as never
      )
    )
    await expect(launch).rejects.toThrow('agent_kept_running_ended')
    expect(spawned).not.toContain('relaySpawn')
  }
)

// A start refused beside a possibly running kept agent proves no exit: death evidence from it would
// resettle the chat's last turn before the kept agent's buffered end replays.
it('a start refused beside an unreachable kept agent settles as unproven, however it is wrapped', async () => {
  vi.resetModules()
  const { KeptProviderRelayUnreachableError } =
    await import('../../../../provider-relay/provider-relay-kept-rebind')
  const { failedAcquisitionSettlement } =
    await import('../../acquisition/structured-agent-session-failed-create-refusal')
  const { AgentSessionAcquisitionExitProvenError } =
    await import('../../acquisition/structured-agent-session-acquisition-errors')
  const { AgentSessionPreSpawnError } =
    await import('../../providers/structured-agent-session-adapter-errors')
  const refused = new KeptProviderRelayUnreachableError(SESSION)
  const wording = { record: null, newSession: false }
  for (const error of [
    refused,
    new AgentSessionAcquisitionExitProvenError(refused),
    new AgentSessionPreSpawnError(refused)
  ]) {
    expect(failedAcquisitionSettlement(error, wording).exitProof).toBe('unproven')
  }
})

async function setupKeptReattachHost(options: {
  awaitKeptReplaySettled: (sessionId: string, signal?: AbortSignal) => Promise<void>
  heldSends?: (sessionId: string) => ReadonlySet<string> | undefined
}) {
  const sessionId = HOST_TEST_SESSION
  const keptDaemon = daemon(INSTANCE, () => [{ ...relay('r-kept'), chatKey: sessionId }])
  registerReattachableProviderRelayAgent('codex-test', { provider: 'codex' })
  installProviderRelayRoute({
    current: async () => keptDaemon,
    all: async () => [keptDaemon],
    appVersion: 'test',
    idleStopMs: () => null
  })
  noteProviderRelayRunPlacement(sessionId, keptDaemon, 'r-kept', INSTANCE)
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' })
  })
  const preId = await rig.workingSend()
  expect((await rig.submission(preId))?.dispatchState).toBe('pending')
  await rig.crashRestartHostFromDisk()
  const unregisterPooled = registerPooledProviderRelayChat(sessionId, {
    reattached: () => true,
    keepable: () => true,
    detachForQuit: async () => true
  })
  rig.adapter.awaitKeptReplaySettled = options.awaitKeptReplaySettled
  if (options.heldSends) {
    rig.adapter.heldSends = options.heldSends
  }
  const reattach = async () => {
    expect(await rig.host.mutations.rebindKeptAgent(sessionId)).toBe('attached')
  }
  const cleanup = async () => {
    unregisterPooled()
    forgetListedProviderRelayChat(sessionId)
    forgetProviderRelayRunVerdict(sessionId)
    installProviderRelayRoute(null)
    await rig.dispose()
  }
  return {
    rig,
    sessionId,
    preId,
    reattach,
    cleanup,
    eventually
  }
}

it('keeps a reattached kept submission accepted when replay echoes it (Case A1)', async () => {
  const replay = Promise.withResolvers<void>()
  const ctx = await setupKeptReattachHost({
    awaitKeptReplaySettled: () => replay.promise
  })
  try {
    await ctx.reattach()
    await ctx.eventually(() =>
      expect(ctx.rig.host.collaboratorsForTests().sessions.get(ctx.sessionId)?.child?.phase).toBe(
        'ready'
      )
    )
    expect((await ctx.rig.submission(ctx.preId))?.dispatchState).toBe('pending')
    // Surviving kept relay replays a matching echo before replay settles.
    await ctx.rig.settleAccepted(ctx.preId, 'replayed-echo')
    replay.resolve()
    await ctx.rig.host.collaboratorsForTests().tasks.drainAttaches()
    const sub = await ctx.rig.submission(ctx.preId)
    expect(sub?.dispatchState).toBe('accepted')
    const journal = ctx.rig.host.collaboratorsForTests().sessions.get(ctx.sessionId)!.journal
    expect(
      (await journal.reads.input({ kind: 'recoverable-submissions' })).submissions
    ).toHaveLength(0)
  } finally {
    await ctx.cleanup()
  }
})

it('marks unconfirmed pre-open handed-over sends unknown after kept replay drains while preserving post-open sends (Case A2)', async () => {
  const replay = Promise.withResolvers<void>()
  const ctx = await setupKeptReattachHost({
    awaitKeptReplaySettled: () => replay.promise
  })
  try {
    await ctx.reattach()
    await ctx.eventually(() =>
      expect(ctx.rig.host.collaboratorsForTests().sessions.get(ctx.sessionId)?.child?.phase).toBe(
        'ready'
      )
    )
    expect((await ctx.rig.submission(ctx.preId))?.dispatchState).toBe('pending')
    const fence = ctx.rig.store.getRecord(ctx.sessionId)!.lease.runtimeFence
    const post = ctx.rig.send('post-open send', undefined, { fence })
    expect(await post.result).toMatchObject({ ok: true })
    await ctx.eventually(async () =>
      expect((await ctx.rig.submission(post.id))?.handedOverAt).toBeDefined()
    )
    expect((await ctx.rig.submission(post.id))?.dispatchState).toBe('pending')
    replay.resolve()
    await ctx.eventually(async () => {
      expect(await ctx.rig.submission(ctx.preId)).toMatchObject({
        dispatchState: 'unknown',
        recovered: true,
        reason: 'host_restarted_before_acknowledgement'
      })
    })
    expect((await ctx.rig.submission(post.id))?.dispatchState).toBe('pending')
  } finally {
    await ctx.cleanup()
  }
})

it('excludes kept submissions still held by the adapter (ACP owesPrompt guard)', async () => {
  let heldId = ''
  const replay = Promise.withResolvers<void>()
  const ctx = await setupKeptReattachHost({
    awaitKeptReplaySettled: () => replay.promise,
    heldSends: () => (heldId ? new Set([heldId]) : new Set())
  })
  heldId = ctx.preId
  try {
    await ctx.reattach()
    await ctx.eventually(() =>
      expect(ctx.rig.host.collaboratorsForTests().sessions.get(ctx.sessionId)?.child?.phase).toBe(
        'ready'
      )
    )
    replay.resolve()
    await ctx.rig.host.collaboratorsForTests().tasks.drainAttaches()
    expect((await ctx.rig.submission(ctx.preId))?.dispatchState).toBe('pending')
  } finally {
    await ctx.cleanup()
  }
})

it('skips pending-unknown when heldSends returns undefined and excludes live handing-over sends', async () => {
  const replayUndefined = Promise.withResolvers<void>()
  const ctxUndefined = await setupKeptReattachHost({
    awaitKeptReplaySettled: () => replayUndefined.promise,
    heldSends: () => undefined
  })
  try {
    await ctxUndefined.reattach()
    await ctxUndefined.eventually(() =>
      expect(
        ctxUndefined.rig.host.collaboratorsForTests().sessions.get(ctxUndefined.sessionId)?.child
          ?.phase
      ).toBe('ready')
    )
    replayUndefined.resolve()
    await ctxUndefined.rig.host.collaboratorsForTests().tasks.drainAttaches()
    expect((await ctxUndefined.rig.submission(ctxUndefined.preId))?.dispatchState).toBe('pending')
  } finally {
    await ctxUndefined.cleanup()
  }

  const replayHandover = Promise.withResolvers<void>()
  const ctxHandover = await setupKeptReattachHost({
    awaitKeptReplaySettled: () => replayHandover.promise
  })
  try {
    await ctxHandover.reattach()
    await ctxHandover.eventually(() =>
      expect(
        ctxHandover.rig.host.collaboratorsForTests().sessions.get(ctxHandover.sessionId)?.child
          ?.phase
      ).toBe('ready')
    )
    const journal = ctxHandover.rig.host
      .collaboratorsForTests()
      .sessions.get(ctxHandover.sessionId)!.journal
    const release = beginStructuredAgentSessionHandover(journal, ctxHandover.preId)
    try {
      replayHandover.resolve()
      await ctxHandover.rig.host.collaboratorsForTests().tasks.drainAttaches()
      expect((await ctxHandover.rig.submission(ctxHandover.preId))?.dispatchState).toBe('pending')
    } finally {
      release()
    }
  } finally {
    await ctxHandover.cleanup()
  }
})

it('cancels pending kept-replay reconciliation cleanly on teardown without racing journalDatabase.close()', async () => {
  let replaySignal: AbortSignal | undefined
  const ctx = await setupKeptReattachHost({
    awaitKeptReplaySettled: (_sessionId, signal) => {
      replaySignal = signal
      return new Promise<void>(() => {})
    }
  })
  await ctx.reattach()
  await ctx.eventually(() => expect(replaySignal).toBeDefined())
  // Must resolve promptly without hanging on awaitKeptReplaySettled or racing DB close.
  await ctx.cleanup()
  expect(replaySignal?.aborted).toBe(true)
})
