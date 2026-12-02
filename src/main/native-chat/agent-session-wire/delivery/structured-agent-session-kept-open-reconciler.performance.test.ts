// Perf contract for #47783: chats waiting on unreachable daemon starts share one retry timer and
// one 5 min cadence, and no timer is left once no chat waits (per-start or per-chat timers, per-start
// cadences, or a timer kept after the last close fail it).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  beginProviderRelayRunAsk,
  noteProviderRelayRunVerdict
} from '../../../provider-relay/provider-relay-launch-inventory'
import type { ProviderRelayRunRecord } from '../../../provider-relay/app-provider-relays'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { StructuredAgentSessionKeptOpens } from './structured-agent-session-kept-open-reconciler'
import { readProcessStartTimeMs } from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function waitingChats(chats: number, starts: number) {
  const records = new Map<string, ProviderRelayRunRecord>()
  const sessions = new Map<string, StructuredAgentSessionHostSession>()
  for (let i = 0; i < chats; i += 1) {
    const sessionId = `chat-${i}`
    records.set(sessionId, {
      sessionId,
      provider: 'codex',
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
      lastRunPlacement: {
        fence: 1,
        kind: 'relayed',
        relayId: `relay-${i}`,
        daemon: { instance: `start-${i % starts}`, pid: 100 + (i % starts), startedAtMs: 1 },
        agent: { hostId: 'host', pid: 1000 + i, processStartTimeMs: 1, spawnToken: `t-${i}` }
      }
    })
    const open = { child: null, journal: { cursor: () => ({ sequence: 0 }) } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reconciler reads only the journal cursor and child of an open session.
    sessions.set(sessionId, open as unknown as StructuredAgentSessionHostSession)
    noteProviderRelayRunVerdict(sessionId, beginProviderRelayRunAsk(sessionId), 'unknown')
  }
  return { records, sessions }
}

it('keeps one retry timer for every waiting chat on every unreachable start, and none once none waits', () => {
  for (const [chats, starts] of [
    [10, 2],
    [100, 20]
  ]) {
    const { records, sessions } = waitingChats(chats, starts)
    const keptOpens = new StructuredAgentSessionKeptOpens({
      sessions,
      serialize: (_id, task) => task(),
      trackStart: (start) => start,
      record: (id) => records.get(id) ?? null,
      fence: () => 1,
      settle: async () => {},
      logger: { warn: () => {} }
    })
    expect(vi.getTimerCount()).toBe(0)

    for (const [id, session] of sessions) {
      keptOpens.adopted(id, session)
    }
    expect(vi.getTimerCount()).toBe(1)

    for (const id of sessions.keys()) {
      keptOpens.closed(id)
    }
    expect(vi.getTimerCount()).toBe(0)
    keptOpens.dispose()
  }
})

it.skipIf(process.platform === 'win32')(
  'wakes on one shared 5 min cadence however many starts wait and whenever each began',
  async () => {
    const realStartMs = await readProcessStartTimeMs(process.pid)
    const settle = async () => {
      for (let i = 0; i < 16; i += 1) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    // A fixed epoch, so the shared cadence's grid falls the same way on every run.
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    vi.resetModules()
    const relays = await import('../../../provider-relay/app-provider-relays')
    const inventory = await import('../../../provider-relay/provider-relay-launch-inventory')
    const { StructuredAgentSessionKeptOpens: KeptOpens } =
      await import('./structured-agent-session-kept-open-reconciler')
    relays.registerReattachableProviderRelayAgent('codex-test', { provider: 'codex' })
    // No daemon start answers, and each one's daemon (this process) is alive: every ask stays unknown.
    relays.installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: 'test',
      idleStopMs: () => null
    })
    const starts = 20
    const asks: { at: number; id: string }[] = []
    const records = new Map<string, ProviderRelayRunRecord>()
    const sessions = new Map<string, StructuredAgentSessionHostSession>()
    const keptOpens = new KeptOpens({
      sessions,
      serialize: (_id, task) => task(),
      trackStart: (start) => start,
      record: (id) => {
        asks.push({ at: Date.now(), id })
        return records.get(id) ?? null
      },
      fence: () => 1,
      settle: async () => {},
      logger: { warn: () => {} }
    })
    for (let i = 0; i < starts; i += 1) {
      const sessionId = `staggered-${i}`
      records.set(sessionId, {
        sessionId,
        provider: 'codex',
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 1,
          kind: 'relayed',
          relayId: `relay-${i}`,
          daemon: { instance: `start-${i}`, pid: process.pid, startedAtMs: realStartMs ?? 1 },
          agent: { hostId: 'host', pid: process.pid, processStartTimeMs: 1, spawnToken: `t-${i}` }
        }
      })
      const open = { child: null, journal: { cursor: () => ({ sequence: 0 }) } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reconciler reads only the journal cursor and child of an open session.
      sessions.set(sessionId, open as unknown as StructuredAgentSessionHostSession)
      inventory.noteProviderRelayRunVerdict(
        sessionId,
        inventory.beginProviderRelayRunAsk(sessionId),
        'unknown'
      )
      keptOpens.adopted(sessionId, sessions.get(sessionId)!)
      // Each start begins waiting 37 s after the last, so their backoffs never line up on their own.
      for (let s = 0; s < 37; s += 1) {
        await vi.advanceTimersByTimeAsync(1_000)
        await settle()
      }
    }
    asks.length = 0
    const hourFrom = Date.now() + 60 * 60_000
    for (let s = 0; s < 2 * 60 * 60; s += 5) {
      await vi.advanceTimersByTimeAsync(5_000)
      await settle()
    }
    const inLastHour = asks.filter(({ at }) => at >= hourFrom)
    const lastHour = new Set(inLastHour.map(({ at }) => at))
    // Every waiting start is still asked.
    expect(new Set(inLastHour.map(({ id }) => id)).size).toBe(starts)
    // At most one wakeup per 5 min for all twenty starts, not one per start (a start whose probe
    // finishes late under load waits for the next shared tick; it never adds one).
    expect(lastHour.size).toBeGreaterThan(0)
    expect(lastHour.size).toBeLessThanOrEqual(12)
    keptOpens.dispose()
  }
)

it.skipIf(process.platform === 'win32')(
  'antigravity recovers from a transient listing timeout on bounded backoff, settles dead daemons, and stops polling with an honest non-live state after 3 attempts',
  async () => {
    const { spawnSync } = await import('node:child_process')
    const { DaemonClientListeners } =
      await import('../../../daemon/transport/client/daemon-client-listener-registry')
    const { structuredAgentSessionLiveFence } =
      await import('../observations/structured-agent-session-work-policy')
    const realStartMs = await readProcessStartTimeMs(process.pid)
    const flush = async () => {
      for (let i = 0; i < 16; i += 1) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    }

    // (1) Transient listing timeout (socket stays connected, no hello) recovers on bounded backoff.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    vi.resetModules()
    {
      const relays = await import('../../../provider-relay/app-provider-relays')
      const { StructuredAgentSessionKeptOpens: KeptOpens } =
        await import('./structured-agent-session-kept-open-reconciler')
      relays.registerReattachableProviderRelayAgent('antigravity', { provider: 'antigravity' })

      let listAttempt = 0
      const client = {
        getDaemonIdentity: () => ({
          providerRelay: true,
          pid: process.pid,
          startedAtMs: realStartMs ?? 1,
          launchNonce: 'agy-transient-inst'
        }),
        ensureConnectedWithin: async () => {},
        onEvent: () => () => {},
        onDisconnected: () => () => {},
        connectedListeners: new DaemonClientListeners<() => void>(),
        request: async (type: string) => {
          if (type !== 'relayList') {
            return {}
          }
          listAttempt += 1
          if (listAttempt <= 2) {
            throw new Error('relayList timed out')
          }
          return {
            daemonInstance: 'agy-transient-inst',
            relays: [
              {
                relayId: 'r-agy-1',
                chatKey: 'agy-transient',
                agent: 'antigravity',
                pid: process.pid,
                spawnedAtMs: 1,
                attached: false,
                exit: null,
                nextSeq: 5,
                ackedSeq: 4,
                pendingCount: 0
              }
            ]
          }
        }
      }
      relays.installProviderRelayRoute({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only members used by liveness
        current: async () => client as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only members used by liveness
        all: async () => [client as never],
        appVersion: 'test',
        idleStopMs: () => null
      })

      const record: ProviderRelayRunRecord = {
        sessionId: 'agy-transient',
        provider: 'antigravity',
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 2,
          kind: 'relayed',
          relayId: 'r-agy-1',
          daemon: {
            instance: 'agy-transient-inst',
            pid: process.pid,
            startedAtMs: realStartMs ?? 1
          },
          agent: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            pid: process.pid,
            processStartTimeMs: realStartMs,
            spawnToken: 't-1'
          }
        }
      }
      // Initial open times out -> unknown.
      expect(await relays.providerRelayRunLiveness(record)).toBe('unknown')
      const open = { child: null, journal: { cursor: () => ({ sequence: 0 }) } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reconciler reads only child and journal.cursor
      const sessions = new Map([
        ['agy-transient', open as unknown as StructuredAgentSessionHostSession]
      ])
      const keptOpens = new KeptOpens({
        sessions,
        serialize: (_id, task) => task(),
        trackStart: (s) => s,
        record: () => record,
        fence: () => 2,
        settle: async () => {},
        logger: { warn: () => {} }
      })
      keptOpens.adopted('agy-transient', sessions.get('agy-transient')!)

      // Attempt 1 at +2s still times out; attempt 2 at +5s succeeds and recovers automatically!
      await vi.advanceTimersByTimeAsync(2_000)
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
      expect(relays.providerRelayRunUnknown('agy-transient')).toBe(true)
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.waitFor(() => expect(relays.providerRelayRunUnknown('agy-transient')).toBe(false))
      expect(relays.keptRunningProviderRelayPid('agy-transient')).toBe(process.pid)
      expect(vi.getTimerCount()).toBe(0)
      keptOpens.dispose()
    }

    // (2) Dead daemon with no hello settles via processesProvenGone within the finite backoff.
    vi.resetModules()
    {
      const relays = await import('../../../provider-relay/app-provider-relays')
      const inventory = await import('../../../provider-relay/provider-relay-launch-inventory')
      const { StructuredAgentSessionKeptOpens: KeptOpens } =
        await import('./structured-agent-session-kept-open-reconciler')
      relays.registerReattachableProviderRelayAgent('antigravity', { provider: 'antigravity' })
      relays.installProviderRelayRoute({
        current: async () => null,
        all: async () => [],
        appVersion: 'test',
        idleStopMs: () => null
      })
      const deadPid = spawnSync(process.execPath, ['-e', '0']).pid ?? 999_999
      const record: ProviderRelayRunRecord = {
        sessionId: 'agy-dead',
        provider: 'antigravity',
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 2,
          kind: 'relayed',
          relayId: 'r-agy-dead',
          daemon: { instance: 'agy-dead-inst', pid: deadPid, startedAtMs: 1 },
          agent: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            pid: deadPid,
            processStartTimeMs: null,
            spawnToken: 't-dead'
          }
        }
      }
      inventory.noteProviderRelayRunVerdict(
        'agy-dead',
        inventory.beginProviderRelayRunAsk('agy-dead'),
        'unknown'
      )
      const settled: string[] = []
      const open = { child: null, journal: { cursor: () => ({ sequence: 3 }) } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reconciler reads only child and journal.cursor
      const sessions = new Map([['agy-dead', open as unknown as StructuredAgentSessionHostSession]])
      const keptOpens = new KeptOpens({
        sessions,
        serialize: (_id, task) => task(),
        trackStart: (s) => s,
        record: () => record,
        fence: () => 2,
        settle: async (id) => {
          settled.push(id)
        },
        logger: { warn: () => {} }
      })
      keptOpens.adopted('agy-dead', sessions.get('agy-dead')!)
      await vi.advanceTimersByTimeAsync(2_000)
      await vi.waitFor(() => expect(settled).toEqual(['agy-dead']))
      expect(vi.getTimerCount()).toBe(0)
      keptOpens.dispose()
    }

    // (3) Permanently unreachable run: 0 timers after 3 finite attempts, honest non-live state,
    //     and immediate recovery on daemon hello or providerRelayRunGate demand.
    vi.resetModules()
    {
      const relays = await import('../../../provider-relay/app-provider-relays')
      const { watchProviderRelayClient } =
        await import('../../../provider-relay/provider-relay-instance-signals')
      const { StructuredAgentSessionKeptOpens: KeptOpens } =
        await import('./structured-agent-session-kept-open-reconciler')
      relays.registerReattachableProviderRelayAgent('antigravity', { provider: 'antigravity' })

      const connectedListeners = new DaemonClientListeners<() => void>()
      let reachable = false
      let listCalls = 0
      const client = {
        getDaemonIdentity: () =>
          reachable
            ? {
                providerRelay: true,
                pid: process.pid,
                startedAtMs: realStartMs ?? 1,
                launchNonce: 'agy-unreach-inst'
              }
            : null,
        ensureConnectedWithin: async () => {},
        onEvent: () => () => {},
        onDisconnected: () => () => {},
        connectedListeners,
        request: async (type: string) => {
          if (type !== 'relayList') {
            return {}
          }
          listCalls += 1
          return {
            daemonInstance: 'agy-unreach-inst',
            relays: [
              {
                relayId: 'r-agy-unreach',
                chatKey: 'agy-unreach',
                agent: 'antigravity',
                pid: process.pid,
                spawnedAtMs: 1,
                attached: false,
                exit: null,
                nextSeq: 5,
                ackedSeq: 4,
                pendingCount: 0
              }
            ]
          }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only DaemonClient members used by liveness/signals
      watchProviderRelayClient(client as never)
      relays.installProviderRelayRoute({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only members used by liveness
        current: async () => client as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only members used by liveness
        all: async () => [client as never],
        appVersion: 'test',
        idleStopMs: () => null
      })

      const record: ProviderRelayRunRecord = {
        sessionId: 'agy-unreach',
        provider: 'antigravity',
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 2,
          kind: 'relayed',
          relayId: 'r-agy-unreach',
          daemon: {
            instance: 'agy-unreach-inst',
            pid: process.pid,
            startedAtMs: realStartMs ?? 1
          },
          agent: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            pid: process.pid,
            processStartTimeMs: realStartMs,
            spawnToken: 't-u'
          }
        }
      }
      expect(await relays.providerRelayRunLiveness(record)).toBe('unknown')
      // While within the 3 backoff attempts, kept-from-last-run stays true.
      expect(relays.providerRelayKeptFromLastRun('agy-unreach')).toBe(true)

      const unreachableEvents: string[] = []
      const recoveredEvents: string[] = []
      const open = { child: null, journal: { cursor: () => ({ sequence: 0 }) } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reconciler reads only child and journal.cursor
      const sessions = new Map([
        ['agy-unreach', open as unknown as StructuredAgentSessionHostSession]
      ])
      const keptOpens = new KeptOpens({
        sessions,
        serialize: (_id, task) => task(),
        trackStart: (s) => s,
        record: () => record,
        fence: () => 2,
        settle: async () => {},
        onUnreachable: (id) => unreachableEvents.push(id),
        onRecovered: (id) => recoveredEvents.push(id),
        logger: { warn: () => {} }
      })
      keptOpens.adopted('agy-unreach', sessions.get('agy-unreach')!)

      // Run all 3 finite backoff attempts (2s + 5s + 15s), waiting for each async probe to settle.
      await vi.advanceTimersByTimeAsync(2_000)
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
      await vi.advanceTimersByTimeAsync(15_000)
      await vi.waitFor(() => expect(unreachableEvents).toEqual(['agy-unreach']))

      // Zero recurring timers after exhaustion, and 0 wakeups over 60 simulated minutes.
      expect(vi.getTimerCount()).toBe(0)
      // Honest non-live state: never looks live while unreachable!
      expect(relays.providerRelayRunUnknown('agy-unreach')).toBe(true)
      expect(relays.providerRelayRunUnreachableExhausted('agy-unreach')).toBe(true)
      expect(relays.providerRelayKeptFromLastRun('agy-unreach')).toBe(false)
      expect(
        structuredAgentSessionLiveFence({
          record: {
            currentFence: 2,
            ownerObservation: { claimStatus: 'live', unreconciled: false, handoffStage: null }
          },
          replaced: {
            fence: 2,
            ...(relays.providerRelayKeptFromLastRun('agy-unreach') ? { kept: true as const } : {})
          },
          child: null
        })
      ).toBeNull()

      const callsBeforeIdle = listCalls
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      await flush()
      expect(listCalls).toBe(callsBeforeIdle)
      expect(vi.getTimerCount()).toBe(0)

      // Daemon reconnect/hello wakes and reconciles immediately!
      reachable = true
      connectedListeners.each((listener) => listener())
      await vi.advanceTimersByTimeAsync(2_000)
      await vi.waitFor(() => expect(recoveredEvents).toEqual(['agy-unreach']))
      expect(relays.providerRelayRunUnknown('agy-unreach')).toBe(false)
      expect(relays.providerRelayRunUnreachableExhausted('agy-unreach')).toBe(false)
      expect(relays.providerRelayKeptFromLastRun('agy-unreach')).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
      keptOpens.dispose()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'mixed-provider daemon start stops polling exhausted antigravity chats even while codex stays on 5-min cadence',
  async () => {
    const realStartMs = await readProcessStartTimeMs(process.pid)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    vi.resetModules()
    const relays = await import('../../../provider-relay/app-provider-relays')
    const inventory = await import('../../../provider-relay/provider-relay-launch-inventory')
    const { StructuredAgentSessionKeptOpens: KeptOpens } =
      await import('./structured-agent-session-kept-open-reconciler')
    relays.registerReattachableProviderRelayAgent('codex-test', { provider: 'codex' })
    relays.registerReattachableProviderRelayAgent('antigravity', { provider: 'antigravity' })
    relays.installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: 'test',
      idleStopMs: () => null
    })

    const records = new Map<string, ProviderRelayRunRecord>()
    const sessions = new Map<string, StructuredAgentSessionHostSession>()
    const readCounts = new Map<string, number>()
    const addChat = (sessionId: string, provider: 'codex' | 'antigravity') => {
      records.set(sessionId, {
        sessionId,
        provider,
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 1,
          kind: 'relayed',
          relayId: `relay-${sessionId}`,
          daemon: {
            instance: 'shared-mixed-inst',
            pid: process.pid,
            startedAtMs: realStartMs ?? 1
          },
          agent: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            pid: process.pid,
            processStartTimeMs: realStartMs,
            spawnToken: `t-${sessionId}`
          }
        }
      })
      const open = { child: null, journal: { cursor: () => ({ sequence: 0 }) } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reconciler reads only child and journal.cursor
      sessions.set(sessionId, open as unknown as StructuredAgentSessionHostSession)
      inventory.noteProviderRelayRunVerdict(
        sessionId,
        inventory.beginProviderRelayRunAsk(sessionId),
        'unknown'
      )
    }
    addChat('mixed-codex', 'codex')
    for (let i = 0; i < 5; i += 1) {
      addChat(`mixed-agy-${i}`, 'antigravity')
    }

    const unreachable: string[] = []
    const keptOpens = new KeptOpens({
      sessions,
      serialize: (_id, task) => task(),
      trackStart: (s) => s,
      record: (id) => {
        readCounts.set(id, (readCounts.get(id) ?? 0) + 1)
        return records.get(id) ?? null
      },
      fence: () => 1,
      settle: async () => {},
      onUnreachable: (id) => unreachable.push(id),
      logger: { warn: () => {} }
    })
    for (const [id, session] of sessions) {
      keptOpens.adopted(id, session)
    }

    // Advance through Antigravity's 3 finite attempts (2s + 5s + 15s), waiting for each async probe to settle.
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    await vi.advanceTimersByTimeAsync(4_000)
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() =>
      expect(unreachable.sort()).toEqual([
        'mixed-agy-0',
        'mixed-agy-1',
        'mixed-agy-2',
        'mixed-agy-3',
        'mixed-agy-4'
      ])
    )

    const agyReadsAfterExhaust = readCounts.get('mixed-agy-0') ?? 0
    const codexReadsBefore = readCounts.get('mixed-codex') ?? 0
    // Advance 20 simulated minutes: Codex keeps polling, Antigravity gets ZERO additional reads!
    for (let step = 0; step < 20; step += 1) {
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    }
    expect(readCounts.get('mixed-codex') ?? 0).toBeGreaterThan(codexReadsBefore)
    for (let i = 0; i < 5; i += 1) {
      expect(readCounts.get(`mixed-agy-${i}`)).toBe(agyReadsAfterExhaust)
    }
    keptOpens.dispose()
  }
)
