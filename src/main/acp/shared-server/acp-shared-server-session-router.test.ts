import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  acpKeptTempFolderActive,
  acpSharedRelayAttemptId,
  adoptAcpKeptTempFolderForRelay,
  allocateAcpKeptTempFolder,
  keptTempExitObserved
} from '../launch/acp-kept-temp-folders'
import { AcpRelayTurns, acpRelayFloorsBySession } from '../process/acp-relay-turns'
import { acpKeptSessionIds } from '../process/acp-kept-agent-state'
import { AcpKeptSession } from '../process/acp-kept-session'
import { AcpPendingCalls } from '../transport/acp-pending-calls'
import { PooledRelayServers } from '../../provider-relay/provider-relay-pooled-servers'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { sendAcpTurnPrompt, type AcpInFlightTurn } from '../turns/acp-structured-turn-settlement'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { AcpLeaseEventDispatcher, MAX_PAUSED_QUEUE_BYTES } from './acp-shared-server-lease-state'
import { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'
import type { AcpSharedServerHost } from './acp-shared-server-types'

function bindWithDispatcher(
  router: AcpSharedServerSessionRouter,
  sessionId: string,
  events: string[],
  opts?: { paused?: boolean }
) {
  const dispatcher = new AcpLeaseEventDispatcher({}, () => {})
  if (opts?.paused) {
    dispatcher.pause()
  }
  let closed = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test host exposes only session registration hooks.
  const host = {
    registerSession: (id: string, lease: AcpSharedServerLease) => router.register(id, lease),
    unregisterSession: (id: string, lease: AcpSharedServerLease) => router.unregister(id, lease)
  } as unknown as AcpSharedServerHost
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test lease exposes only delivery and close hooks.
  const lease = {
    get closed() {
      return closed
    },
    handleServerLost: () => {
      if (closed) {
        return
      }
      closed = true
      dispatcher.unbind(host, lease)
      dispatcher.clear()
    },
    deliverNotification: (method: string, params: unknown) => {
      if (opts?.paused) {
        dispatcher.deliverNotification(closed, method, params, lease.handleServerLost)
      } else {
        events.push(`notify:${method}:${JSON.stringify(params)}`)
      }
    },
    handleRequest: (method: string, params: unknown) => {
      events.push(`request:${method}:${JSON.stringify(params)}`)
      return { outcome: { outcome: 'selected', optionId: 'allow' } }
    }
  } as unknown as AcpSharedServerLease
  dispatcher.bind(host, lease, sessionId)
  return { dispatcher, lease }
}

describe('AcpSharedServerSessionRouter unrouted frames', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds unclaimed notifications, requests, and settlements in order and drains them on claim', async () => {
    let seq = 10
    const discarded: string[] = []
    const router = new AcpSharedServerSessionRouter()
    router.configureKeep({
      holdUnclaimed: (id) => id === 'sA',
      currentSeq: () => seq,
      onNotification: () => {},
      onDiscarded: (id) => discarded.push(id)
    })
    const events: string[] = []
    router.routeNotification('session/update', { sessionId: 'sA', n: 1 })
    seq = 11
    const reqPromise = Promise.resolve(
      router.routeRequest(
        'session/request_permission',
        { sessionId: 'sA', tool: 'bash' },
        { id: 1, signal: new AbortController().signal }
      )
    )
    seq = 12
    expect(router.enqueueSettlement('sA', () => events.push('settled:sA'))).toBe(true)

    bindWithDispatcher(router, 'sA', events)
    expect(await reqPromise).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(discarded).toEqual([])
    expect(events).toEqual([
      'notify:session/update:{"sessionId":"sA","n":1}',
      'settled:sA',
      'request:session/request_permission:{"sessionId":"sA","tool":"bash"}'
    ])
  })

  it('unbinds cleanly on bind() paused-buffer overflow so a replacement lease can bind', async () => {
    const router = new AcpSharedServerSessionRouter()
    router.configureKeep({
      holdUnclaimed: () => true,
      currentSeq: () => 1,
      onNotification: () => {}
    })
    // Settlement before overflowing notifications must still run on overflow teardown.
    let priorSettled = false
    router.enqueueSettlement('sOver', () => {
      priorSettled = true
    })
    // Exceed paused byte cap across 3 notifications, followed by a permission request.
    const big = 'x'.repeat(Math.ceil(MAX_PAUSED_QUEUE_BYTES / 2))
    router.routeNotification('session/update', { sessionId: 'sOver', big })
    router.routeNotification('session/update', { sessionId: 'sOver', big })
    router.routeNotification('session/update', { sessionId: 'sOver', big })
    const perm = Promise.resolve(
      router.routeRequest(
        'session/request_permission',
        { sessionId: 'sOver' },
        { id: 10, signal: new AbortController().signal }
      )
    )

    const first = bindWithDispatcher(router, 'sOver', [], { paused: true })
    expect(first.lease.closed).toBe(true)
    expect(priorSettled).toBe(true)
    expect(router.leaseFor('sOver')).toBeUndefined()
    expect(await perm).toEqual({ outcome: { outcome: 'cancelled' } })
    // A fresh lease can now bind the same sessionId without throwing.
    const events: string[] = []
    bindWithDispatcher(router, 'sOver', events)
    expect(router.leaseFor('sOver')).toBeDefined()
  })

  it('keeps non-kept early session/new notifications capped at 64 and cleared on endSessionCreate', () => {
    const router = new AcpSharedServerSessionRouter()
    router.beginSessionCreate()
    for (let i = 0; i < 80; i += 1) {
      router.routeNotification('session/update', { sessionId: 'new-1', i })
    }
    const events: string[] = []
    bindWithDispatcher(router, 'new-1', events)
    expect(events).toHaveLength(64)
    expect(events[0]).toContain('"i":16')
    router.routeNotification('session/update', { sessionId: 'new-2', i: 1 })
    router.endSessionCreate()
    const events2: string[] = []
    bindWithDispatcher(router, 'new-2', events2)
    expect(events2).toHaveLength(0)
  })

  it('sweeps unclaimed frames after the TTL when the session never opens and isolates throwing settlements', async () => {
    vi.useFakeTimers()
    let seq = 5
    const changed = vi.fn()
    const discarded: string[] = []
    const router = new AcpSharedServerSessionRouter(changed)
    router.configureKeep({
      holdUnclaimed: (id) => id === 'never-opened',
      currentSeq: () => seq,
      onNotification: () => {},
      onDiscarded: (id) => discarded.push(id)
    })
    router.enqueueSettlement('never-opened', () => {
      throw new Error('boom')
    })
    const perm = Promise.resolve(
      router.routeRequest(
        'session/request_permission',
        { sessionId: 'never-opened' },
        { id: 2, signal: new AbortController().signal }
      )
    )
    seq = 6
    const unknown = Promise.resolve(
      router.routeRequest(
        'custom/unknown',
        { sessionId: 'never-opened' },
        { id: 3, signal: new AbortController().signal }
      )
    ).catch((err: unknown) => err)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(await perm).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(await unknown).toBeInstanceOf(Error)
    expect(discarded).toEqual(['never-opened'])
    expect(changed).toHaveBeenCalled()
  })

  it('evicts the oldest unclaimed session bucket past the 2000-frame cap and settles it', async () => {
    const discarded: string[] = []
    const router = new AcpSharedServerSessionRouter()
    router.configureKeep({
      holdUnclaimed: () => true,
      currentSeq: () => 1,
      onNotification: () => {},
      onDiscarded: (id) => discarded.push(id)
    })
    const perm = Promise.resolve(
      router.routeRequest(
        'session/request_permission',
        { sessionId: 'oldest' },
        { id: 4, signal: new AbortController().signal }
      )
    )
    for (let i = 0; i < 2_000; i += 1) {
      router.routeNotification('session/update', { sessionId: 'flood', i })
    }
    expect(await perm).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(discarded).toEqual(['oldest'])
  })

  it('holds the per-session relay floor at unclaimed A turn start across B TTL discard until A answer is read', async () => {
    vi.useFakeTimers()
    const floors = acpRelayFloorsBySession(false)
    const lost: string[] = []
    const router = new AcpSharedServerSessionRouter()
    const unclaimed = new Set(['sA', 'sB'])
    router.configureKeep({
      holdUnclaimed: (id) => unclaimed.has(id),
      currentSeq: () => undefined,
      onNotification: () => {},
      onDiscarded: (id) => {
        unclaimed.delete(id)
        lost.push(id)
        floors.dropSession(id)
      }
    })
    const promptA = Promise.withResolvers<string>()
    const trackedA = floors.turnsFor('sA').track((onId) => {
      onId(101)
      return promptA.promise
    }, true)
    floors.turnsFor('sB')
    const floor = floors.ackFloor()
    const chunk = (sessionId: string, text: string) =>
      JSON.stringify({
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
        }
      })

    // B's bucket starts at t=0; A's turn starts at seq 10 (t=5s) and stays unclaimed.
    floor.observe(8, chunk('sB', 'b0'))
    router.routeNotification('session/update', { sessionId: 'sB', seq: 8 })
    await vi.advanceTimersByTimeAsync(5_000)
    floor.observe(10, chunk('sA', 'a1'))
    floor.observe(12, chunk('sB', 'b1'))
    router.routeNotification('session/update', { sessionId: 'sB', seq: 12 })
    expect(floor.floor(12)).toBe(10)

    // TTL sweep discards B at t=30s; lose(B) fires, while relay floor holds at A's turn start (10).
    await vi.advanceTimersByTimeAsync(25_000)
    expect(lost).toEqual(['sB'])
    expect(floor.floor(12)).toBe(10)
    expect('earliestSeq' in router.unrouted).toBe(false)

    // A trailing update for dropped B must not resurrect B or pin the floor.
    floor.observe(13, chunk('sB', 'b-late'))
    floor.observe(
      14,
      JSON.stringify({ jsonrpc: '2.0', id: 101, result: { stopReason: 'end_turn' } })
    )
    promptA.resolve('done')
    await trackedA
    expect(floor.floor(14)).toBeNull()
  })

  it('ignores unscoped l: entries in acpKeptSessionIds and skips answered prior prompts on single-turn recovery', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal child stub for kept-state parsing.
    const fakeChild = {
      relayId: 'r-1',
      attachedFrom: 0,
      exited: null,
      initializeLine: null,
      kept: { at: () => [], drop: () => {} },
      releaseOutput: () => {},
      replayAcked: () => false,
      attachResult: {
        maxClientRequestId: 5,
        kept: [
          { seq: 1, name: 'l:"sessionUpdate":"config_option_update"' },
          { seq: 2, name: 'l:"sessionUpdate":"config_option_update":s1' },
          { seq: 3, name: 'q:authenticate' },
          { seq: 4, name: 'a:session/new:s2' }
        ],
        outstanding: [
          { id: 1, method: 'session/prompt', sessionId: 's1', answered: true },
          { id: 2, method: 'session/prompt', sessionId: 's1' }
        ]
      }
    } as unknown as RelayedProviderChild

    expect([...acpKeptSessionIds(fakeChild)].sort()).toEqual(['s1', 's2'])

    // Per-chat recovery (no sessionId) adopts only the running prompt (id=2), never answered id=1.
    const perChatCalls = new AcpPendingCalls(() => undefined)
    const perChat = new AcpKeptSession(
      { child: fakeChild, turns: new AcpRelayTurns() },
      perChatCalls,
      () => {}
    )
    expect(perChatCalls.pending.has(1)).toBe(false)
    expect(perChatCalls.pending.has(2)).toBe(true)
    const perChatDone = perChat.earlierPrompts(1)[0]!.answered()
    perChatCalls.pending.get(2)!.resolve({ stopReason: 'end_turn' })
    expect(await perChatDone).toEqual({ stopReason: 'end_turn' })

    // Per-session recovery with 1 running turn picks id=2, while 2-turn steer gets [id=1, id=2].
    const sharedCalls = new AcpPendingCalls(() => undefined)
    const shared = new AcpKeptSession(
      { child: fakeChild, turns: new AcpRelayTurns() },
      sharedCalls,
      () => {},
      { sessionId: 's1' }
    )
    expect(shared.earlierPrompts(1)).toHaveLength(1)
    expect(shared.earlierPrompts(2)).toHaveLength(2)
    let singleSettled = false
    const singleDone = shared.earlierPrompts(1)[0]!.answered(() => {
      singleSettled = true
    })
    sharedCalls.pending.get(1)!.resolve({ stopReason: 'end_turn' })
    await Promise.resolve()
    expect(singleSettled).toBe(false)
    sharedCalls.pending.get(2)!.resolve({ stopReason: 'max_tokens' })
    expect(await singleDone).toEqual({ stopReason: 'max_tokens' })
    expect(singleSettled).toBe(true)
  })

  it('does not emit unhandledRejection when PooledRelayServers handBack rejects', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const fake = {
        exited: false,
        ready: Promise.resolve(),
        keep: { endedChats: new Set<string>() }
      }
      const servers = new PooledRelayServers<typeof fake, unknown>({
        reattach: async () => {
          throw new Error('boom')
        }
      })
      await expect(
        servers.handBack('r-1', fake, async () => {
          throw new Error('handBack boom')
        })
      ).rejects.toThrow('handBack boom')
      await new Promise((r) => setTimeout(r, 0))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})

describe('AcpRelayTurns overlapping prompt steering', () => {
  it('keeps every prompt-steered prompt on the wire, in order, each settling its own answer', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal child stub for kept-state parsing.
    const child = {
      relayId: 'r-3',
      attachedFrom: 0,
      exited: null,
      initializeLine: null,
      kept: { at: () => [], drop: () => {} },
      releaseOutput: () => {},
      replayAcked: () => false,
      attachResult: {
        maxClientRequestId: 7,
        kept: [{ seq: 1, name: 'a:session/new:s1' }],
        outstanding: [
          { id: 4, method: 'session/prompt', sessionId: 's1', answered: true },
          { id: 5, method: 'session/prompt', sessionId: 's1', answered: true, replayedWhole: true },
          { id: 6, method: 'session/prompt', sessionId: 's1', replayedWhole: true }
        ]
      }
    } as unknown as RelayedProviderChild
    const calls = new AcpPendingCalls(() => undefined)
    const session = new AcpKeptSession({ child, turns: new AcpRelayTurns() }, calls, () => {}, {
      sessionId: 's1'
    })
    const prompts = session.earlierPrompts(3)
    // Each prompt says whether the replay holds it whole: a cut inside the oldest leaves it partial.
    expect(prompts.map((prompt) => prompt.whole)).toEqual([false, true, true])
    const answers = prompts.map((prompt) => prompt.answered())
    calls.pending.get(4)!.resolve({ stopReason: 'end_turn' })
    calls.pending.get(5)!.resolve({ stopReason: 'cancelled' })
    calls.pending.get(6)!.resolve({ stopReason: 'max_tokens' })
    expect(await Promise.all(answers)).toEqual([
      { stopReason: 'end_turn' },
      { stopReason: 'cancelled' },
      { stopReason: 'max_tokens' }
    ])
    // Fewer wanted: the newest, as a single message or a steer behind the active one binds.
    expect(session.earlierPrompts(2)).toHaveLength(2)
    expect(await session.earlierPrompts(1)[0]!.answered()).toEqual({ stopReason: 'max_tokens' })
  })

  it('tracks all overlapping prompt ids even when the second settles before the first', async () => {
    const turns = new AcpRelayTurns()
    const floor = turns.ackFloor()
    const first = Promise.withResolvers<string>()
    const second = Promise.withResolvers<string>()
    const chunk = (id: string) =>
      JSON.stringify({
        method: 'session/update',
        params: {
          sessionId: 'sA',
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: id,
            content: { type: 'text', text: 'a' }
          }
        }
      })

    const p1 = turns.track((onId) => {
      onId(1)
      return first.promise
    })
    floor.observe(10, chunk('m1'))
    expect(floor.floor(10)).toBe(10)

    const p2 = turns.track((onId) => {
      onId(2)
      return second.promise
    })
    // Second prompt answers first at seq 11; floor stays held while prompt 1 runs.
    floor.observe(11, JSON.stringify({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } }))
    second.resolve('ok2')
    await p2
    expect(floor.floor(11)).toBe(10)

    // First prompt answers at seq 12, followed by next-turn chunk at seq 13 before microtask end().
    floor.observe(12, JSON.stringify({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } }))
    floor.observe(13, chunk('m2'))
    first.resolve('ok1')
    await p1
    // m1 (seq 10 <= answeredAt 12) is cleared, while next-turn m2 (seq 13 > 12) stays held.
    expect(floor.floor(13)).toBe(13)
  })
})

describe('sendAcpTurnPrompt adopted wire-order callback', () => {
  it('passes synchronous onResult/onError to adopted earlier prompt on promptSteers dialects', () => {
    const events: string[] = []
    const entry: AcpInFlightTurn = {
      send: { clientMessageId: 'm1', prompt: [], requestedAt: 1, adopted: true },
      sent: true
    }
    sendAcpTurnPrompt(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only dialect/lane fields read by sendAcpTurnPrompt.
        connection: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal dialect flag under test.
        dialect: { promptSteers: true } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal lane fields read by sendAcpTurnPrompt.
        lane: {
          translator: { injectsPromptIdentity: false, context: { hidden: { release: () => {} } } }
        } as never
      },
      entry,
      'p1',
      {
        onResult: (r) => events.push(`sync:${r.stopReason}`),
        onError: () => events.push('err')
      },
      (received) => {
        received?.({ stopReason: 'end_turn' })
        return Promise.resolve({ stopReason: 'end_turn' })
      }
    )
    // Settled synchronously before any microtask, and deduplicated against the promise resolution.
    expect(events).toEqual(['sync:end_turn'])
  })
})

describe('adoptAcpKeptTempFolderForRelay', () => {
  it('adopts a preserved kept folder once even under concurrent adoption attempts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'acp-adopt-'))
    try {
      const created = await allocateAcpKeptTempFolder({
        dataDirectory: dir,
        agent: 'antigravity',
        poolKey: 'pool-1',
        daemon: { instance: 'inst-1', pid: 1234, startedAtMs: 1_000 }
      })
      await created.updateOwner({ relayId: 'relay-1', observedAtMs: 2_000 })
      await created.removeIfProvenExited(false)
      expect(acpKeptTempFolderActive(created.path)).toBe(false)
      expect(existsSync(created.path)).toBe(true)

      expect(
        acpSharedRelayAttemptId(`acp-shared:antigravity:${created.attemptId}`, 'antigravity')
      ).toBe(created.attemptId)
      const [first, second] = await Promise.all([
        adoptAcpKeptTempFolderForRelay({
          dataDirectory: dir,
          agent: 'antigravity',
          poolKey: 'pool-1',
          relayId: 'relay-1',
          daemonInstance: 'inst-1'
        }),
        adoptAcpKeptTempFolderForRelay({
          dataDirectory: dir,
          agent: 'antigravity',
          poolKey: 'pool-1',
          relayId: 'relay-1',
          daemonInstance: 'inst-1'
        })
      ])
      const winners = [first, second].filter((f) => f !== null)
      expect(winners).toHaveLength(1)
      expect(winners[0]?.path).toBe(created.path)
      expect(acpKeptTempFolderActive(created.path)).toBe(true)
      // A folder held for unproven-exit sweep is skipped by adoption so its callback stays intact.
      let swept = false
      winners[0]!.holdUntilSwept(() => {
        swept = true
      })
      const skipped = await adoptAcpKeptTempFolderForRelay({
        dataDirectory: dir,
        agent: 'antigravity',
        poolKey: 'pool-1',
        relayId: 'relay-1',
        daemonInstance: 'inst-1'
      })
      expect(skipped).toBeNull()
      keptTempExitObserved(created.path)
      expect(swept).toBe(true)
      await winners[0]!.removeIfProvenExited(true)
      expect(existsSync(created.path)).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
