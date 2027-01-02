import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { beforeEach, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../../../../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../../../../daemon/protocol/daemon-provider-relay-protocol'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionOperationKey } from '#shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import type { AgentSessionRecordCommand } from '../../../../runtime/agent-session/records/agent-session-record-command'
import type { AgentSessionStoreState } from '../../../../runtime/agent-session/records/agent-session-store-state'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { recordingStructuredAgentSessionLogger } from './structured-agent-session-logger.test-fixture'
import { readProcessStartTimeMs } from '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { turnVerdictFromDeathEvidence } from '../../termination/structured-agent-session-stale-turn-verdict'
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
    await import('#shared/agent-session/lifecycle/agent-session-run-placement')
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
      await import('#shared/agent-session/lifecycle/leases/agent-session-conversation-view')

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

      // A probed exit, absent pid or not, proves the root gone and ends the turn at its last proof of life.
      for (const outcome of ['pid-absent', 'exit-observed'] as const) {
        const probedOut = evictAgentSessionOwner({
          record: { ...live, lease: { ...live.lease, handoffStage: 'recovering' } },
          expectedFence: 3,
          probe: { outcome },
          now: 5
        })
        expect(await relays.providerRelayRunLiveness(probedOut, { fresh: true })).toBe('gone')
        expect(turnVerdictFromDeathEvidence(probedOut.lease.deathEvidence, 3)).toEqual({
          state: 'interrupted',
          completedAt: 2
        })
      }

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

      const { noteRetiringProviderRelayDaemon, retiringProviderRelayAtLaunch } =
        await import('../../../../provider-relay/provider-relay-exit-probes')
      noteRetiringProviderRelayDaemon({ ...daemonInfo, launchNonce: 'daemon-start-alive' })
      const retirement = retiringProviderRelayAtLaunch(unstampedLegacy)
      expect(retiringProviderRelayAtLaunch({ ...unstampedLegacy, sessionId: 'peer' })).toBe(
        retirement
      )
      expect(await Promise.race([retirement, setImmediate('pending')])).toBe('pending')
      liveDaemon.kill('SIGKILL')
      expect(await retirement).toBe(true)
      expect(await relays.providerRelayRunLiveness(unstampedLegacy, { fresh: true })).toBe('gone')
    } finally {
      stopTracking()
      if (!liveDaemon.killed) {
        liveDaemon.kill('SIGKILL')
      }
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
      reattachKept: async () => 'attached',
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

it.skipIf(process.platform === 'win32').each(['attached', 'gone'] as const)(
  "a closed chat's late '%s' reattach leaves the reopened chat waiting for its own",
  async (staleOutcome) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let listing: ProviderRelayInfo[] | 'busy' = 'busy'
    const relays = await fresh([daemon(INSTANCE, () => listing)])
    const record = chat(relayed(process.pid, process.pid))
    expect(await relays.providerRelayRunLiveness(record)).toBe('unknown')
    const { StructuredAgentSessionKeptOpens } =
      await import('../../delivery/structured-agent-session-kept-open-reconciler')
    const openChat = () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reconciler reads only child and journal.cursor
      ({ child: null, journal: { cursor: () => ({ epoch: 'e', sequence: 5 }) } }) as never
    const closed = openChat()
    const reopened = openChat()
    const sessions = new Map([[SESSION, closed]])
    const stale = Promise.withResolvers<'attached' | 'gone'>()
    const closedAsked = Promise.withResolvers<void>()
    const reopenedAsked = Promise.withResolvers<void>()
    const settle = vi.fn(async () => {})
    const opens = new StructuredAgentSessionKeptOpens({
      sessions,
      serialize: (_id, task) => task(),
      trackStart: (start) => start,
      record: () => record,
      fence: () => 4,
      settle,
      reattachKept: async (_id, open) => {
        if (open === closed) {
          closedAsked.resolve()
          return stale.promise
        }
        reopenedAsked.resolve()
        return 'attached'
      },
      logger: { warn: () => {} }
    })
    try {
      opens.adopted(SESSION, closed)
      listing = [relay('r-1')]
      await vi.advanceTimersByTimeAsync(2_000)
      await closedAsked.promise

      opens.closed(SESSION)
      sessions.set(SESSION, reopened)
      expect(opens.adopted(SESSION, reopened, true)).toBe(true)
      stale.resolve(staleOutcome)
      await vi.advanceTimersByTimeAsync(4_000)

      await reopenedAsked.promise
      expect(settle).not.toHaveBeenCalled()
    } finally {
      opens.dispose()
      vi.useRealTimers()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  "one chat's unfinished reattach never holds the next ask for its daemon start's other chats",
  async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const OTHER = 'other-chat'
    let listing: ProviderRelayInfo[] | 'busy' = 'busy'
    const relays = await fresh([daemon(INSTANCE, () => listing)])
    const run = relayed(process.pid, process.pid)
    const records = new Map([
      [SESSION, chat(run)],
      [OTHER, { ...chat({ ...run, relayId: 'r-2' }), sessionId: OTHER }]
    ])
    const { StructuredAgentSessionKeptOpens } =
      await import('../../delivery/structured-agent-session-kept-open-reconciler')
    const openChat = () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reconciler reads only child and journal.cursor
      ({ child: null, journal: { cursor: () => ({ epoch: 'e', sequence: 5 }) } }) as never
    const sessions = new Map([
      [SESSION, openChat()],
      [OTHER, openChat()]
    ])
    const asked = new Map([...records.keys()].map((id) => [id, Promise.withResolvers<void>()]))
    const settled = Promise.withResolvers<string>()
    const opens = new StructuredAgentSessionKeptOpens({
      sessions,
      serialize: (_id, task) => task(),
      trackStart: (start) => start,
      record: (id) => records.get(id) ?? null,
      fence: () => 4,
      settle: async (id) => settled.resolve(id),
      reattachKept: async (id) => {
        asked.get(id)?.resolve()
        return id === SESSION ? new Promise(() => {}) : 'unresolved'
      },
      logger: { warn: () => {} }
    })
    try {
      for (const [id, record] of records) {
        expect(await relays.providerRelayRunLiveness(record)).toBe('unknown')
        opens.adopted(id, sessions.get(id)!)
      }
      const other = { ...relay('r-2'), chatKey: OTHER }
      listing = [relay('r-1'), other]
      await vi.advanceTimersByTimeAsync(2_000)
      await Promise.all([...asked.values()].map(({ promise }) => promise))

      listing = [relay('r-1'), { ...other, exit: { code: 0, signal: null } }]
      await vi.advanceTimersByTimeAsync(4_000)
      expect(await settled.promise).toBe(OTHER)
    } finally {
      opens.dispose()
      vi.useRealTimers()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'a run released while its daemon is silent keeps its runtime for the next launch until it settles as gone',
  async ({ onTestFinished }) => {
    const { pid: daemonPid, agent: liveDaemon } = liveAgent()
    onTestFinished(() => void liveDaemon.kill('SIGKILL'))
    const root = await mkdtemp(join(tmpdir(), 'orca-gone-run-'))
    onTestFinished(async () => {
      await closeTestAgentSessionDatabase(root)
      await rm(root, { recursive: true, force: true })
    })
    const startedAtMs = (await readProcessStartTimeMs(daemonPid)) ?? 1
    let listing: ProviderRelayInfo[] | 'busy' = 'busy'
    await fresh([daemon('daemon-start-alive', () => listing)])
    const { createStructuredAgentSessionOwnerProbe } =
      await import('../../../../runtime/agent-session/ownership/structured-agent-session-owner-probe')
    const { resolveStructuredSessionRecovery } =
      await import('../../recovery/structured-agent-session-recovery-resolution')
    const { reserveAgentSessionOwner } =
      await import('../../../../runtime/agent-session/ownership/agent-session-lease-transitions')
    const { agentSessionReplacedRuntimes } =
      await import('../../../../runtime/agent-session/ownership/agent-session-replaced-runtime')
    const { attributeAgentSessionRuntimeRecord } =
      await import('../../../../runtime/agent-session/records/agent-session-runtime-attribution')
    const { applyAgentSessionRecordCommand } =
      await import('../../../../runtime/agent-session/records/agent-session-record-command')
    const { settleFailedAgentSessionAcquisition } =
      await import('../../../../runtime/agent-session/ownership/agent-session-acquisition-failure-settlement')
    const {
      openStructuredAgentSessionConversationJournal,
      resettleOpenStructuredAgentSessionConversation
    } = await import('../structured-agent-session-conversation-open')
    const { currentPlacementKey } =
      await import('../../../../provider-relay/provider-relay-placed-records')

    // A pooled run never records its root exit, so only its settlement can end its recovery.
    const live = attributeAgentSessionRuntimeRecord(
      undefined,
      await liveRelayedRecord(
        { pid: daemonPid, startedAtMs },
        { agentPid: daemonPid, workload: 'lease-1' }
      ),
      undefined,
      'runtime-1'
    )
    const state: AgentSessionStoreState = {
      records: new Map([
        [SESSION, { ...live, lease: { ...live.lease, handoffStage: 'recovering' } }]
      ]),
      operations: new Map(),
      retiredClaimKeys: [],
      unreadableRecords: new Map(),
      sessionTabs: null
    }
    const current = () => state.records.get(SESSION)!
    const nextLaunchRuntime = () =>
      agentSessionReplacedRuntimes(state, { hostId: 'local', incarnation: 'runtime-3' }).get(
        SESSION
      )?.runtime
    const store = {
      hostId: 'local',
      getRecord: current,
      getConversation: () => agentSessionConversationView(current()),
      replacedRuntime: () => undefined,
      usageLimitContinueCancelReceipt: () => undefined,
      updateRecord: async (id: string, command: AgentSessionRecordCommand) => {
        const applied = applyAgentSessionRecordCommand(current(), command)
        state.records.set(id, applied.record)
        return applied.result
      }
    }

    const stopOwnerProcess = vi.fn()
    const recovery = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery reads only hostId, getRecord and updateRecord here
      store: store as never,
      probeRecord: createStructuredAgentSessionOwnerProbe('local'),
      now: () => 10,
      stopOwnerProcess
    }
    expect(await resolveStructuredSessionRecovery(recovery, SESSION)).toBe('resolved')
    expect(stopOwnerProcess).not.toHaveBeenCalled()
    expect(current().lease).toMatchObject({ claimStatus: 'released', ownerProcess: null })
    expect(nextLaunchRuntime()).toBe('runtime-1')

    const failStart = (operationId: string, exitProof: 'unproven' | 'processless') => {
      const { record: reserved } = reserveAgentSessionOwner({
        record: current(),
        expectedFence: current().lease.runtimeFence,
        probe: { outcome: 'reservation-unused' },
        reservation: {
          spawnToken: 'refused-start',
          handoffOperationId: operationId,
          claimKeyId: 'k2',
          now: 11,
          leaseTtlMs: 10
        }
      })
      state.records.set(SESSION, reserved)
      const whileReserved = nextLaunchRuntime()
      state.operations.set(agentSessionOperationKey('caller', operationId), {
        callerKey: 'caller',
        operationId,
        fingerprint: 'fp',
        operationTimestamp: 11,
        recordedAt: 11,
        expiresAt: 100,
        outcome: { status: 'pending' }
      })
      settleFailedAgentSessionAcquisition(state, {
        sessionId: SESSION,
        fence: reserved.lease.runtimeFence,
        spawnToken: 'refused-start',
        callerKey: 'caller',
        operationId,
        outcome: { status: 'failed', code: 'agent_session_operation_invalid' },
        exitProof,
        now: 12
      })
      return [whileReserved, nextLaunchRuntime()]
    }
    const released = current()
    // A start that failed, before or after its spawn, proves nothing about the older run.
    expect(failStart('start-1', 'unproven')).toEqual(['runtime-1', 'runtime-1'])
    expect(failStart('start-2', 'processless')).toEqual(['runtime-1', 'runtime-1'])
    const unsettled = current()
    expect(unsettled.lease.deathEvidence?.kind).toBe('pid-absent')

    // The run's own exit ends its recovery, also once a later start replaced that evidence.
    state.records.set(SESSION, {
      ...released,
      lease: {
        ...released.lease,
        deathEvidence: {
          kind: 'exit-observed',
          detail: 'exited',
          observedAt: 10,
          ownerFence: live.lease.runtimeFence
        }
      }
    })
    expect(nextLaunchRuntime()).toBeUndefined()
    expect(failStart('start-3', 'processless')).toEqual([undefined, undefined])
    state.records.set(SESSION, unsettled)

    const journalDatabase = await openTestAgentSessionDatabase(root)
    const { logger, entries } = recordingStructuredAgentSessionLogger()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the open reads only these store members
    const openDeps = { journalDatabase, logger, store: store as never }
    const open = async () => {
      const { session } = await openStructuredAgentSessionConversationJournal(
        openDeps,
        store.getConversation()
      )
      await resettleOpenStructuredAgentSessionConversation(openDeps, SESSION, session)
      await session.journal.close()
    }
    await open()
    expect(nextLaunchRuntime()).toBe('runtime-1')
    listing = [relay('r-evicted', { code: 0, signal: null })]
    const run = currentPlacementKey(current())
    await open()
    expect(entries).toEqual([])
    expect(nextLaunchRuntime()).toBeUndefined()
    // Repairs still pending for the settled run match it by this key.
    expect(currentPlacementKey(current())).toBe(run)
  }
)
