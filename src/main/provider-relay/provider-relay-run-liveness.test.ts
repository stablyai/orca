import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'

const AGENT = 'codex-liveness-test'
const PROVIDER = 'codex'

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await once(child, 'exit')
  return child.pid!
}

function makeRelay(
  relayId: string,
  chatKey: string,
  overrides: Partial<ProviderRelayInfo> = {}
): ProviderRelayInfo {
  return {
    relayId,
    chatKey,
    agent: AGENT,
    pid: process.pid,
    spawnedAtMs: 1,
    attached: false,
    exit: null,
    nextSeq: 10,
    ackedSeq: 10,
    pendingCount: 0,
    ...overrides
  }
}

function makeRecord(chatKey: string, instance: string, relayId: string, startedAtMs: number) {
  return {
    sessionId: chatKey,
    provider: PROVIDER,
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
    lastRunPlacement: {
      fence: 1,
      kind: 'relayed' as const,
      daemon: { instance, pid: process.pid, startedAtMs },
      relayId,
      agent: {
        hostId: LOCAL_EXECUTION_HOST_ID,
        pid: process.pid,
        processStartTimeMs: startedAtMs,
        spawnToken: 'liveness-test-token'
      }
    }
  }
}

type FakeDaemonOptions = {
  instance: string
  startedAtMs: number
  onRelayList: (payload?: {
    relayIds?: string[]
    chatKeys?: string[]
  }) => Promise<ProviderRelayListResult> | ProviderRelayListResult
  onRelayClose?: (payload?: {
    relayId?: string
  }) => Promise<Record<string, unknown>> | Record<string, unknown>
}

function makeFakeClient(options: FakeDaemonOptions): DaemonClient {
  const raw = {
    protocolVersion: PROTOCOL_VERSION,
    isConnected: () => true,
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true as const,
      providerRelayKeep: true as const,
      pid: process.pid,
      startedAtMs: options.startedAtMs,
      launchNonce: options.instance
    }),
    onEvent: () => () => {},
    onConnectionClosed: () => () => {},
    connectedListeners: new DaemonClientListeners<() => void>(),
    request: async (
      type: string,
      payload?: { relayIds?: string[]; chatKeys?: string[]; relayId?: string }
    ) => {
      if (type === 'relayList') {
        return await options.onRelayList(payload)
      }
      if (type === 'relayClose') {
        return options.onRelayClose ? await options.onRelayClose(payload) : { closed: true }
      }
      return {}
    },
    disconnect: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: complete DaemonClient test stub for provider-relay liveness and listing.
  return raw as unknown as DaemonClient
}

async function loadFreshModules(client: DaemonClient) {
  vi.resetModules()
  const relays = await import('./app-provider-relays')
  const inventory = await import('./provider-relay-launch-inventory')
  const ownership = await import('./provider-relay-ownership')
  relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
  relays.installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: '1.4.290',
    idleStopMs: () => null
  })
  return { relays, inventory, ownership }
}

describe('unreachable daemon start settling only on proven evidence', () => {
  // A daemon start that can't answer (connection timeout, lost endpoint) is not dead: its agents
  // may still be live behind it. The kept snapshot's root exit settles the run only with the tree
  // close proven; an unproven close stays unknown until both processes are independently proven
  // gone. No fake verdict here: the pids are the test process's own (alive) or a real child's
  // (dead), probed against the real process table.

  async function loadUnreachable() {
    vi.resetModules()
    const relays = await import('./app-provider-relays')
    const inventory = await import('./provider-relay-launch-inventory')
    const channel = await import('./provider-relay-channel')
    const client = makeFakeClient({
      instance: 'never-connected',
      startedAtMs: 1,
      onRelayList: () => ({ daemonInstance: 'never-connected', relays: [] })
    })
    relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
    // No client ever names this start: instanceClient resolves null for it.
    relays.installProviderRelayRoute({
      current: async () => client,
      all: async () => [],
      appVersion: '1.4.290',
      idleStopMs: () => null
    })
    return { relays, inventory, channel, client }
  }

  it('keeps a tree-close-unproven root exit unknown while the processes are still live', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const { relays, inventory, channel, client } = await loadUnreachable()
    const instance = 'unreachable-live-start'
    const relay = makeRelay('r-unproven', 'chat-unproven', {
      exit: { code: 0, signal: null },
      treeCloseUnproven: true
    })
    inventory.rememberKeptProviderRelay('chat-unproven', {
      channel: channel.providerRelayChannel(client),
      info: relay,
      daemonInstance: instance
    })
    const record = makeRecord('chat-unproven', instance, relay.relayId, startedAtMs)
    // Daemon and agent pids are the test process's own: the table proves them live, so no
    // independent proof exists for the unproven subtree. Pre-fix this settled 'gone'.
    expect(await relays.providerRelayRunLiveness(record)).toBe('unknown')
    expect(inventory.keptProviderRelay('chat-unproven')).toBeDefined()
  })

  it('settles a root exit whose close proved the tree, even with unreachable start', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const { relays, inventory, channel, client } = await loadUnreachable()
    const instance = 'unreachable-proven-start'
    // Same root exit, but the close ladder proved the descendants gone: terminal evidence.
    const relay = makeRelay('r-proven', 'chat-proven', { exit: { code: 0, signal: null } })
    inventory.rememberKeptProviderRelay('chat-proven', {
      channel: channel.providerRelayChannel(client),
      info: relay,
      daemonInstance: instance
    })
    const record = makeRecord('chat-proven', instance, relay.relayId, startedAtMs)
    expect(await relays.providerRelayRunLiveness(record)).toBe('gone')
    expect(inventory.keptProviderRelay('chat-proven')).toBeUndefined()
  })

  it('settles an unproven close only when both processes are independently proven gone', async () => {
    // A real dead pid: the child's, gone after its exit.
    const child = spawn(process.execPath, ['-e', 'setImmediate(() => {})'], { stdio: 'ignore' })
    const deadPid = child.pid
    expect(deadPid).toBeGreaterThan(0)
    await new Promise<void>((resolve) => child.on('exit', () => resolve()))

    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const { relays, inventory, channel, client } = await loadUnreachable()
    const instance = 'unreachable-dead-start'
    const relay = makeRelay('r-dead', 'chat-dead', {
      exit: { code: 0, signal: null },
      treeCloseUnproven: true
    })
    inventory.rememberKeptProviderRelay('chat-dead', {
      channel: channel.providerRelayChannel(client),
      info: relay,
      daemonInstance: instance
    })
    const record: Parameters<typeof relays.providerRelayRunLiveness>[0] = {
      ...makeRecord('chat-dead', instance, relay.relayId, startedAtMs),
      lastRunPlacement: {
        fence: 1,
        kind: 'relayed',
        daemon: { instance, pid: deadPid, startedAtMs },
        relayId: relay.relayId,
        agent: {
          hostId: LOCAL_EXECUTION_HOST_ID,
          pid: deadPid,
          processStartTimeMs: startedAtMs,
          spawnToken: 'dead-pid-token'
        }
      }
    }
    expect(await relays.providerRelayRunLiveness(record)).toBe('gone')
    expect(inventory.keptProviderRelay('chat-dead')).toBeUndefined()
  })
})

describe('targeted provider relay liveness lookup', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('sends targeted relayIds, settles absent same-start relays, rejects mismatched daemonInstance, recovers from lost replies, and reuses in-flight/fresh full listings', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const instance = 'daemon-targeted-1'
    const calls: unknown[] = []
    let replyDaemonInstance: string = instance
    let failNext = false
    let releaseFullList: (() => void) | null = null
    let relaysById = new Map<string, ProviderRelayInfo>()

    const client = makeFakeClient({
      instance,
      startedAtMs,
      onRelayList: async (payload) => {
        calls.push(payload)
        if (failNext) {
          failNext = false
          throw new Error('connection dropped mid-request')
        }
        if (!payload && releaseFullList === null) {
          await new Promise<void>((resolve) => {
            releaseFullList = resolve
          })
        }
        const rows = payload?.relayIds
          ? payload.relayIds
              .map((id) => relaysById.get(id))
              .filter((r): r is ProviderRelayInfo => !!r)
          : [...relaysById.values()]
        return {
          daemonInstance: replyDaemonInstance,
          relays: rows,
          listsChats: true,
          closesFinishedRelays: true
        }
      }
    })
    const { relays, inventory, ownership } = await loadFreshModules(client)
    const stopTracking = ownership.trackManagedProviderRelayOwnership()
    try {
      const record = makeRecord('chat-target', instance, 'r-target', startedAtMs)

      // 1. Targeted lookup when absent settles the same-start observation and records closesFinishedRelays.
      expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
      expect(calls).toEqual([{ relayIds: ['r-target'] }])
      expect(ownership.providerRelayStartsCovered(new Set())).toBe(true)
      expect(inventory.providerRelayInstanceReportsOutputEnded(instance)).toBe(true)

      // 2. Mismatched daemonInstance is rejected as unknown and leaves ownership unsettled.
      calls.length = 0
      replyDaemonInstance = 'daemon-other-start'
      expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('unknown')
      expect(calls).toEqual([{ relayIds: ['r-target'] }])
      expect(ownership.providerRelayStartsCovered(new Set())).toBe(false)

      // 3. Lost reply fails closed to unknown without poisoning subsequent asks.
      calls.length = 0
      replyDaemonInstance = instance
      failNext = true
      expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('unknown')
      relaysById = new Map([['r-target', makeRelay('r-target', 'chat-target')]])
      expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('kept')
      expect(calls).toEqual([{ relayIds: ['r-target'] }, { relayIds: ['r-target'] }])

      // 4. Reuses an in-flight full listing (even when fresh=true) and a fresh full listing with zero extra RPCs.
      calls.length = 0
      relaysById = new Map()
      const fullPending = inventory.listProviderRelayInstance(client, instance, true, true)
      const inFlightCheck = relays.providerRelayRunLiveness(record, { fresh: true })
      await new Promise((resolve) => setImmediate(resolve))
      releaseFullList!()
      expect(await fullPending).not.toBeNull()
      expect(await inFlightCheck).toBe('gone')
      expect(await relays.providerRelayRunLiveness(record)).toBe('gone')
      expect(calls).toEqual([undefined])
    } finally {
      stopTracking()
    }
  })

  it('updates providerRelayListedIdleStopped from targeted replies and keeps observe-only reads side-effect free', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const instance = 'daemon-idle-stopped'
    const idleStoppedRelay = makeRelay('r-idle', 'chat-idle', {
      exit: { code: 0, signal: null, idleStopped: true }
    })
    let currentRelay: ProviderRelayInfo | null = idleStoppedRelay

    const client = makeFakeClient({
      instance,
      startedAtMs,
      onRelayList: (payload) => ({
        daemonInstance: instance,
        relays:
          currentRelay && (!payload?.relayIds || payload.relayIds.includes(currentRelay.relayId))
            ? [currentRelay]
            : [],
        listsChats: true,
        closesFinishedRelays: true
      })
    })
    const { relays, inventory } = await loadFreshModules(client)
    const record = makeRecord('chat-idle', instance, 'r-idle', startedAtMs)

    // Observer read updates providerRelayListedIdleStopped (used by restart-candidate filtering) without mutating idleStoppedThisRun.
    expect(await relays.providerRelayRunLiveness(record, { observe: true })).toBe('gone')
    expect(inventory.providerRelayListedIdleStopped(instance, 'r-idle')).toBe(true)
    expect(inventory.providerRelayChatsIdleStoppedThisRun().has('chat-idle')).toBe(false)

    // Non-observer read records idleStoppedThisRun as well.
    expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
    expect(inventory.providerRelayListedIdleStopped(instance, 'r-idle')).toBe(true)
    expect(inventory.providerRelayChatsIdleStoppedThisRun().has('chat-idle')).toBe(true)

    // A later targeted reply where the relay is absent clears providerRelayListedIdleStopped.
    currentRelay = null
    expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
    expect(inventory.providerRelayListedIdleStopped(instance, 'r-idle')).toBe(false)

    // Re-seed idle-stopped state and verify forgetProviderRelayListingEntry clears it.
    currentRelay = idleStoppedRelay
    expect(await relays.providerRelayRunLiveness(record, { observe: true })).toBe('gone')
    expect(inventory.providerRelayListedIdleStopped(instance, 'r-idle')).toBe(true)
    inventory.forgetProviderRelayListingEntry(instance, 'r-idle')
    expect(inventory.providerRelayListedIdleStopped(instance, 'r-idle')).toBe(false)

    // A fresh targeted lookup within the 2 s full-listing window updates that cached entry so non-fresh reads see it.
    currentRelay = makeRelay('r-idle', 'chat-idle')
    await inventory.listProviderRelayInstance(client, instance, true, true)
    expect(await relays.providerRelayRunLiveness(record)).toBe('kept')
    currentRelay = null
    expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
    expect(await relays.providerRelayRunLiveness(record)).toBe('gone')
  })

  it('detects older daemons that ignore relayIds and falls back to one coalesced full listing', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const instance = 'daemon-legacy'
    const calls: unknown[] = []
    const closed: string[] = []
    let now = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const liveRelays = Array.from({ length: 20 }, (_, i) => makeRelay(`r-${i}`, `chat-${i}`))
    const unsupported = makeRelay('r-unsupported', 'chat-unsupported', {
      agent: 'agent-from-newer-build'
    })
    const idleStopped = makeRelay('r-idle-legacy', 'chat-idle-legacy', {
      exit: { code: 0, signal: null, idleStopped: true }
    })
    const allRelays = [...liveRelays, unsupported, idleStopped]

    const client = makeFakeClient({
      instance,
      startedAtMs,
      onRelayList: async (payload) => {
        calls.push(payload)
        // Yield once so concurrent callers arrive while the first probe is in flight.
        await new Promise((resolve) => setImmediate(resolve))
        // Legacy daemon ignores payload.relayIds and omits listsChats/closesFinishedRelays.
        return { daemonInstance: instance, relays: allRelays }
      },
      onRelayClose: (payload) => {
        if (payload?.relayId) {
          closed.push(payload.relayId)
        }
        return { closed: true }
      }
    })
    const { relays, inventory, ownership } = await loadFreshModules(client)
    const stopTracking = ownership.trackManagedProviderRelayOwnership()
    try {
      const records = [
        ...liveRelays.map((r) => makeRecord(r.chatKey, instance, r.relayId, startedAtMs)),
        makeRecord('chat-idle-legacy', instance, 'r-idle-legacy', startedAtMs),
        makeRecord('chat-missing', instance, 'r-missing', startedAtMs)
      ]

      // 1. N concurrent observe-only checks against a cold legacy daemon make exactly 1 relayList RPC.
      const verdicts = await Promise.all(
        records.map((record) => relays.providerRelayRunLiveness(record, { observe: true }))
      )
      expect(calls).toHaveLength(1)
      expect(verdicts.slice(0, 20).every((v) => v === 'kept')).toBe(true)
      expect(verdicts[20]).toBe('gone')
      expect(verdicts[21]).toBe('gone')
      expect(inventory.providerRelayListedIdleStopped(instance, 'r-idle-legacy')).toBe(true)
      expect(closed).toEqual([])

      // 2. Non-observer within 2 s reuses the adopted listing (0 extra relayList) and closes unsupported once.
      expect(await relays.providerRelayRunLiveness(records[0])).toBe('kept')
      expect(calls).toHaveLength(1)
      expect(closed).toEqual(['r-unsupported'])

      // 3. After the 2 s window expires, concurrent checks coalesce directly onto 1 full listing (undefined payload),
      //    and absent relays settle ownership even when other relays are still present on the daemon.
      calls.length = 0
      now += 2_500
      stopTracking()
      const stopMissingTracking = ownership.trackManagedProviderRelayOwnership()
      try {
        expect(await relays.providerRelayRunLiveness(records[21], { observe: true })).toBe('gone')
        expect(ownership.providerRelayStartsCovered(new Set())).toBe(true)
        calls.length = 0
        now += 2_500
        const refreshed = await Promise.all(
          records.slice(0, 20).map((record) => relays.providerRelayRunLiveness(record))
        )
        expect(refreshed.every((v) => v === 'kept')).toBe(true)
        expect(calls).toEqual([undefined])
      } finally {
        stopMissingTracking()
      }
    } finally {
      stopTracking()
    }
  })

  it('preserves active-daemon idleStopped/reportsOutputEnded across another daemon full-listing prune and in-flight adoption', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    let now = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const instanceA = 'daemon-multi-a'
    const instanceB = 'daemon-multi-b'
    const idleA = makeRelay('r-idle-a', 'chat-idle-a', {
      exit: { code: 0, signal: null, idleStopped: true }
    })

    const clientA = makeFakeClient({
      instance: instanceA,
      startedAtMs,
      onRelayList: (payload) => ({
        daemonInstance: instanceA,
        relays: !payload?.relayIds || payload.relayIds.includes('r-idle-a') ? [idleA] : [],
        listsChats: true,
        closesFinishedRelays: true
      })
    })
    const clientB = makeFakeClient({
      instance: instanceB,
      startedAtMs,
      onRelayList: () => ({
        daemonInstance: instanceB,
        relays: [makeRelay('r-live-b', 'chat-live-b')]
      })
    })

    vi.resetModules()
    const relays = await import('./app-provider-relays')
    const inventory = await import('./provider-relay-launch-inventory')
    relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
    relays.installProviderRelayRoute({
      current: async () => clientA,
      all: async () => [clientA, clientB],
      appVersion: '1.4.290',
      idleStopMs: () => null
    })

    // 1. Seed launch listing for instanceA at T=1000, then advance past 2 s.
    await inventory.listProviderRelayInstance(clientA, instanceA, true, true)
    now += 3_000

    // 2. Targeted observe lookup on instanceA records idleStopped + reportsOutputEnded;
    //    a concurrent full listing on instanceB prunes expired instanceListings but MUST NOT wipe instanceA metadata.
    const recA = makeRecord('chat-idle-a', instanceA, 'r-idle-a', startedAtMs)
    expect(await relays.providerRelayRunLiveness(recA, { observe: true })).toBe('gone')
    await inventory.listProviderRelayInstance(clientB, instanceB, true, true)
    expect(inventory.providerRelayListedIdleStopped(instanceA, 'r-idle-a')).toBe(true)
    expect(inventory.providerRelayInstanceReportsOutputEnded(instanceA)).toBe(true)

    // 3. Cold legacy probe adopting a full reply while a newer full listing is still in flight still records idleStopped.
    const instanceC = 'daemon-legacy-race'
    const idleC = makeRelay('r-idle-c', 'chat-idle-c', {
      exit: { code: 0, signal: null, idleStopped: true }
    })
    const releaseC: { probe?: () => void; full?: () => void } = {}
    const clientC = makeFakeClient({
      instance: instanceC,
      startedAtMs,
      onRelayList: async (payload) => {
        await new Promise<void>((resolve) => {
          releaseC[payload?.relayIds ? 'probe' : 'full'] = resolve
        })
        return {
          daemonInstance: instanceC,
          relays: [makeRelay('r-other-c', 'chat-other-c'), idleC]
        }
      }
    })
    relays.installProviderRelayRoute({
      current: async () => clientC,
      all: async () => [clientC],
      appVersion: '1.4.290',
      idleStopMs: () => null
    })
    const recC = makeRecord('chat-idle-c', instanceC, 'r-idle-c', startedAtMs)
    const probeCheck = relays.providerRelayRunLiveness(recC, { observe: true })
    await new Promise((resolve) => setImmediate(resolve))
    const fullPendingC = inventory.listProviderRelayInstance(clientC, instanceC, true, true)
    await new Promise((resolve) => setImmediate(resolve))
    releaseC.probe!()
    expect(await probeCheck).toBe('gone')
    expect(inventory.providerRelayListedIdleStopped(instanceC, 'r-idle-c')).toBe(true)
    releaseC.full!()
    await fullPendingC
  })

  it('settles a pooled run with an unanswered daemon only when the shared server is proven gone by pid/start time, never via spawn token or under requireTreeCloseProof', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const absentPid = await deadPid()
    const instance = 'daemon-pooled-unanswered'
    const readSpawnToken = vi.fn(async () => 'other-chat-spawn-token')

    vi.resetModules()
    vi.doMock('../runtime/agent-session/ownership/agent-session-spawn-token-readback', () => ({
      readEchoedAgentSessionSpawnToken: readSpawnToken
    }))
    try {
      const relays = await import('./app-provider-relays')
      const ownership = await import('./provider-relay-ownership')
      relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
      const client = makeFakeClient({
        instance,
        startedAtMs,
        onRelayList: () => {
          throw new Error('daemon unanswered')
        }
      })
      relays.installProviderRelayRoute({
        current: async () => client,
        all: async () => [client],
        appVersion: '1.4.290',
        idleStopMs: () => null
      })

      const pooledRecord = (
        chatKey: string,
        relayId: string,
        agent: { pid: number; processStartTimeMs: number | null; spawnToken?: string }
      ) => ({
        sessionId: chatKey,
        provider: PROVIDER,
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 1,
          kind: 'relayed' as const,
          daemon: { instance, pid: process.pid, startedAtMs },
          relayId,
          workload: `lease-${chatKey}`,
          agent: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            pid: agent.pid,
            processStartTimeMs: agent.processStartTimeMs,
            spawnToken: agent.spawnToken ?? 'chat-own-spawn-token'
          }
        }
      })

      const stopTracking = ownership.trackManagedProviderRelayOwnership()
      try {
        // 1. Dead shared server pid -> gone, settling observation-only retention.
        const deadServer = pooledRecord('chat-dead-server', 'r-dead', {
          pid: absentPid,
          processStartTimeMs: startedAtMs
        })
        expect(await relays.providerRelayRunLiveness(deadServer, { fresh: true })).toBe('gone')
        expect(ownership.providerRelayStartsCovered(new Set())).toBe(true)

        // 2. Chat delete (requireTreeCloseProof) still requires the live daemon proven gone.
        expect(
          await relays.providerRelayRunLiveness(deadServer, {
            fresh: true,
            requireTreeCloseProof: true
          })
        ).toBe('unknown')

        // 3. Live shared server stays unknown even when spawn token would mismatch on Linux.
        const liveServer = pooledRecord('chat-live-server', 'r-live', {
          pid: process.pid,
          processStartTimeMs: startedAtMs,
          spawnToken: 'chat-own-spawn-token'
        })
        expect(await relays.providerRelayRunLiveness(liveServer, { fresh: true })).toBe('unknown')
        expect(readSpawnToken).not.toHaveBeenCalled()

        // 4. Live pid with no start time recorded stays indeterminate -> unknown.
        const noStartTime = pooledRecord('chat-no-start', 'r-no-start', {
          pid: process.pid,
          processStartTimeMs: null
        })
        expect(await relays.providerRelayRunLiveness(noStartTime, { fresh: true })).toBe('unknown')

        // 5. Reused pid (mismatched start time) proves the original shared server gone.
        const reusedPid = pooledRecord('chat-reused-pid', 'r-reused', {
          pid: process.pid,
          processStartTimeMs: startedAtMs - 60_000
        })
        expect(await relays.providerRelayRunLiveness(reusedPid, { fresh: true })).toBe('gone')

        // 6. Dead daemon + live shared server with mismatched Linux spawn token stays unknown
        //    (both with and without requireTreeCloseProof) and never reads spawnToken.
        const deadDaemonLiveServer = {
          ...pooledRecord('chat-dead-daemon-live-server', 'r-dead-daemon-live-server', {
            pid: process.pid,
            processStartTimeMs: startedAtMs,
            spawnToken: 'chat-own-spawn-token'
          }),
          lastRunPlacement: {
            fence: 1,
            kind: 'relayed' as const,
            daemon: { instance: 'daemon-pooled-dead', pid: absentPid, startedAtMs },
            relayId: 'r-dead-daemon-live-server',
            workload: 'lease-chat-dead-daemon-live-server',
            agent: {
              hostId: LOCAL_EXECUTION_HOST_ID,
              pid: process.pid,
              processStartTimeMs: startedAtMs,
              spawnToken: 'chat-own-spawn-token'
            }
          }
        }
        expect(await relays.providerRelayRunLiveness(deadDaemonLiveServer, { fresh: true })).toBe(
          'unknown'
        )
        expect(
          await relays.providerRelayRunLiveness(deadDaemonLiveServer, {
            fresh: true,
            requireTreeCloseProof: true
          })
        ).toBe('unknown')
        expect(readSpawnToken).not.toHaveBeenCalled()
      } finally {
        stopTracking()
      }
    } finally {
      vi.doUnmock('../runtime/agent-session/ownership/agent-session-spawn-token-readback')
    }
  })

  it('re-asks the pooled gate on any reattach or cached rejected-ready failure and starts fresh once gone', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const instance = 'daemon-pooled-reattach'
    let verdict: 'kept' | 'gone' = 'kept'
    let gateAsks = 0

    const client = makeFakeClient({
      instance,
      startedAtMs,
      onRelayList: () => ({
        daemonInstance: instance,
        relays: [makeRelay('r-pool', 'shared-server')],
        listsChats: true,
        closesFinishedRelays: true
      })
    })
    const { relays, inventory } = await loadFreshModules(client)
    const { PooledRelayServers } = await import('./provider-relay-pooled-servers')
    const { providerRelayChannel } = await import('./provider-relay-channel')

    const keptInfo = makeRelay('r-pool', 'shared-server')
    relays.installProviderRelayRunGate(async (chatKey) => {
      gateAsks += 1
      if (verdict === 'kept') {
        const ask = inventory.beginProviderRelayRunAsk(chatKey)
        await inventory.placeKeptProviderRelay(
          chatKey,
          {
            channel: providerRelayChannel(client),
            info: keptInfo,
            daemonInstance: instance,
            reportsOutputEnded: true
          },
          ask
        )
      }
      return verdict
    })

    const run = {
      relayId: 'r-pool',
      daemon: { instance, pid: process.pid, startedAtMs },
      workload: 'lease-1'
    }

    // 1. Reattach failure (non-Ended error) re-asks the gate and returns null once gone.
    const failingAttach = new PooledRelayServers({
      reattach: async () => {
        throw new Error('transport failed')
      }
    })
    await expect(failingAttach.serverFor('chat-attach', run, {})).rejects.toBeInstanceOf(
      relays.KeptProviderRelayUnreachableError
    )
    expect(gateAsks).toBe(2)

    let attachAttempts = 0
    const attachThenGone = new PooledRelayServers({
      reattach: async () => {
        attachAttempts += 1
        verdict = 'gone'
        throw new Error('transport failed after server exited')
      }
    })
    verdict = 'kept'
    expect(await attachThenGone.serverFor('chat-attach-gone', run, {})).toBeNull()
    expect(attachAttempts).toBe(1)

    // 2. Rejected ready evicts the failed entry from byRelay and re-asks the gate instead of wedging.
    verdict = 'kept'
    const rejectedReady = Promise.reject(new Error('handshake failed'))
    rejectedReady.catch(() => {})
    const cachedBadServer = { exited: false, ready: rejectedReady }
    const servers = new PooledRelayServers({
      reattach: () => cachedBadServer
    })
    await expect(servers.serverFor('chat-ready', run, {})).rejects.toBeInstanceOf(
      relays.KeptProviderRelayUnreachableError
    )
    expect(servers.find(run.relayId)).toBeUndefined()
    // Once the gate reports gone, the next send returns null.
    verdict = 'gone'
    expect(await servers.serverFor('chat-ready', run, {})).toBeNull()

    // 3. Rejected ready when gate returns gone returns null and evicts the stale entry from byRelay
    //    so a subsequent call does not hit the stale rejected promise.
    const freshServer = { exited: false, ready: Promise.resolve() }
    let reattachCalls = 0
    const evictOnGone = new PooledRelayServers<
      { exited: boolean; ready: Promise<unknown> },
      unknown
    >({
      reattach: () => {
        reattachCalls += 1
        return freshServer
      }
    })
    evictOnGone.noteAttached(run.relayId, cachedBadServer)
    verdict = 'gone'
    expect(await evictOnGone.serverFor('chat-ready-gone', run, {})).toBeNull()
    expect(evictOnGone.find(run.relayId)).toBeUndefined()
    verdict = 'kept'
    expect(await evictOnGone.serverFor('chat-ready-gone', run, {})).toBe(freshServer)
    expect(reattachCalls).toBe(1)
  })

  it('does not cache null-start-time pooled server probes across PID reuse within the 2 s window', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const instance = 'daemon-null-start-reuse'
    const reusedServerPid = 424_242
    let serverProbeCalls = 0

    vi.resetModules()
    vi.doMock('../runtime/agent-session/ownership/agent-session-process-identity-probe', () => ({
      probeAgentSessionProcessIdentity: vi.fn(
        async ({ identity }: { identity: { pid: number } }) => {
          if (identity.pid === reusedServerPid) {
            serverProbeCalls += 1
            return serverProbeCalls === 1
              ? { outcome: 'pid-absent' }
              : { outcome: 'indeterminate', reason: 'missing-start-time' }
          }
          return { outcome: 'identity-match' }
        }
      )
    }))
    try {
      const relays = await import('./app-provider-relays')
      relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
      const client = makeFakeClient({
        instance,
        startedAtMs,
        onRelayList: () => {
          throw new Error('daemon unanswered')
        }
      })
      relays.installProviderRelayRoute({
        current: async () => client,
        all: async () => [client],
        appVersion: '1.4.290',
        idleStopMs: () => null
      })

      const record = {
        sessionId: 'chat-null-start-reuse',
        provider: PROVIDER,
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 1,
          kind: 'relayed' as const,
          daemon: { instance, pid: process.pid, startedAtMs },
          relayId: 'r-null-start',
          workload: 'lease-null-start',
          agent: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            pid: reusedServerPid,
            processStartTimeMs: null,
            spawnToken: 'chat-own-spawn-token'
          }
        }
      }

      // First ask sees the absent PID -> gone.
      expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
      // Immediate second ask within 2 s must re-probe so a new live process reusing that PID stays unknown.
      expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('unknown')
      expect(serverProbeCalls).toBe(2)
    } finally {
      vi.doUnmock('../runtime/agent-session/ownership/agent-session-process-identity-probe')
    }
  })

  it('retains a late positive start-time-qualified probe past the 2 s window so the next ask settles gone immediately', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const instance = 'daemon-slow-positive-proof'
    const slowServerPid = 424_243
    let now = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    let serverProbeCalls = 0
    let resolveServerProbe: ((result: { outcome: 'pid-absent' }) => void) | null = null

    vi.resetModules()
    vi.doMock('../runtime/agent-session/ownership/agent-session-process-identity-probe', () => ({
      probeAgentSessionProcessIdentity: vi.fn(
        async ({ identity }: { identity: { pid: number } }) => {
          if (identity.pid === slowServerPid) {
            serverProbeCalls += 1
            return await new Promise<{ outcome: 'pid-absent' }>((resolve) => {
              resolveServerProbe = resolve
            })
          }
          return { outcome: 'identity-match' }
        }
      )
    }))
    try {
      const relays = await import('./app-provider-relays')
      relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
      const client = makeFakeClient({
        instance,
        startedAtMs,
        onRelayList: () => {
          throw new Error('daemon unanswered')
        }
      })
      relays.installProviderRelayRoute({
        current: async () => client,
        all: async () => [client],
        appVersion: '1.4.290',
        idleStopMs: () => null
      })

      const record = {
        sessionId: 'chat-slow-positive-proof',
        provider: PROVIDER,
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 1,
          kind: 'relayed' as const,
          daemon: { instance, pid: process.pid, startedAtMs },
          relayId: 'r-slow-positive',
          workload: 'lease-slow-positive',
          agent: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            pid: slowServerPid,
            processStartTimeMs: startedAtMs,
            spawnToken: 'chat-own-spawn-token'
          }
        }
      }

      // Call 1 exceeds deadlineMs and returns unknown while the probe is still running.
      expect(await relays.providerRelayRunLiveness(record, { fresh: true, waitMs: 20 })).toBe(
        'unknown'
      )
      expect(serverProbeCalls).toBe(1)

      // Probe finishes >2 s later with a positive exit proof.
      now += 2_500
      resolveServerProbe!({ outcome: 'pid-absent' })
      await new Promise((resolve) => setImmediate(resolve))

      // Call 2 immediately settles as gone from the retained positive proof without re-probing.
      now += 1_000
      expect(await relays.providerRelayRunLiveness(record, { fresh: true, waitMs: 20 })).toBe(
        'gone'
      )
      expect(serverProbeCalls).toBe(1)
    } finally {
      vi.doUnmock('../runtime/agent-session/ownership/agent-session-process-identity-probe')
    }
  })
})
