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
})
