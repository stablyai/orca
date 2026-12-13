import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { selectStructuredAgentContextUsage } from '../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { AgentSessionSubscribeEvent } from '../../../shared/agent-session/agent-session-wire'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalTurnItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { resolveAgentJournalTurnRowWrite } from './agent-journal-turn-row-revision'
import type { StructuredAgentSessionEventSink } from '../agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { SubscriberDeliveryLane } from '../agent-session-wire/publication/subscribers/agent-session-subscriber-delivery-lane'
import { AgentSessionContextUsageDelivery } from '../agent-session-wire/publication/subscribers/agent-session-context-usage-delivery'
import { AgentSessionSubscribers } from '../agent-session-wire/publication/subscribers/structured-agent-session-subscribers'
import type { Subscriber } from '../agent-session-wire/publication/subscribers/agent-session-subscribe-input'
import {
  fixture,
  journals,
  SESSION
} from '../agent-session-wire/publication/subscribers/testing/structured-agent-session-subscriber-contract.test-fixture'
import { ClaudeContextFacts } from '../../claude/context-usage/claude-context-facts'
import { ClaudeOpenTurn } from '../../claude/structured/turns/claude-open-turn'
import { CodexContextUsageTracker } from '../../codex/structured/journal/codex-context-usage'
import { codexTurnLifecycleIdentity } from '../../codex/structured/journal/codex-structured-journal-translation-turns'
import { createCodexJournalTranslator } from '../../codex/structured/journal/codex-structured-journal-translation'
import type { CodexStructuredSessionEvent } from '../../codex/structured/session-lifecycle/codex-structured-session-state'

function createTurnSink() {
  const rows = new Map<string, AgentJournalRenderItem>()
  const writes: { itemId: string; body: AgentJournalItemBody }[] = []
  const liveUpdates: (AgentSessionContextUsage | null)[] = []
  const order: string[] = []
  const flushSources = new Set<{ flush: () => void }>()
  let closed = false
  let sequence = 0
  let currentLive: AgentSessionContextUsage | null = null

  const applyRow = (itemId: string, body: AgentJournalItemBody): void => {
    if (closed) {
      return
    }
    const prior = rows.get(itemId)
    sequence += 1
    writes.push({ itemId, body })
    order.push(`write:${body.kind}`)
    rows.set(itemId, {
      itemId,
      revision: (prior?.revision ?? 0) + 1,
      sequence: prior?.sequence ?? sequence,
      observedAt: prior?.observedAt ?? 1,
      body
    })
  }

  const sink: StructuredAgentSessionEventSink = {
    bindLiveText: (source) => {
      flushSources.add(source)
      return () => flushSources.delete(source)
    },
    appendItem: (identity, body) => applyRow(agentJournalItemKey(identity), body),
    tryAppendItem: (identity, body) => {
      if (closed) {
        return { accepted: false, reason: 'closed' }
      }
      applyRow(agentJournalItemKey(identity), body)
      return { accepted: true }
    },
    appendTombstone: () => {},
    publish: () => {},
    tryPublish: () => (closed ? { accepted: false, reason: 'closed' } : { accepted: true }),
    setContextUsage: (usage) => {
      currentLive = usage
      liveUpdates.push(usage)
      order.push(usage === null ? 'live:clear' : 'live:set')
    },
    appendLifecycleBatch: (_settlementId, mutations) => {
      if (closed) {
        return { accepted: false, reason: 'closed' }
      }
      for (const mutation of mutations) {
        if (mutation.kind === 'item') {
          applyRow(agentJournalItemKey(mutation.identity), mutation.body)
        }
      }
      return { accepted: true }
    },
    tryAppendLifecycleBatch: (_settlementId, mutations) => {
      if (closed) {
        return { accepted: false, reason: 'closed' }
      }
      for (const mutation of mutations) {
        if (mutation.kind === 'item') {
          applyRow(agentJournalItemKey(mutation.identity), mutation.body)
        }
      }
      return { accepted: true }
    },
    tryReviseResolvedItem: (reservedBytes, resolution) => {
      if (closed) {
        return { accepted: false, reason: 'closed' }
      }
      if (resolution.kind !== 'turn-row') {
        return { accepted: true }
      }
      const view = {
        itemBody: (id: string) => rows.get(id)?.body ?? null,
        newestTurn: () => {
          const turns = [...rows.values()].filter((row) => row.body.kind === 'turn')
          return turns.at(-1) ?? null
        },
        contextWindowHeld: () =>
          [...rows.values()].some(
            (row) => row.body.kind === 'turn' && row.body.contextUsage?.window !== undefined
          )
      }
      const resolved = resolveAgentJournalTurnRowWrite(
        view,
        resolution.target,
        resolution.write,
        reservedBytes
      )
      if (resolved) {
        applyRow(agentJournalItemKey(resolved.identity), resolved.body)
      }
      return { accepted: true }
    },
    tryReviseResolvedItemAndPublish: (reservedBytes, resolution) =>
      sink.tryReviseResolvedItem!(reservedBytes, resolution, {
        turnScope: { kind: 'thread' }
      })
  }

  return {
    sink,
    writes,
    liveUpdates,
    order,
    rows,
    drainAndClose: () => {
      for (const source of flushSources) {
        source.flush()
      }
      closed = true
    },
    turnWrites: (): AgentJournalTurnItem[] =>
      writes.flatMap((w) => (w.body.kind === 'turn' ? [w.body] : [])),
    selectedUsage: () =>
      selectStructuredAgentContextUsage([...rows.values()], undefined, 0, currentLive)
  }
}

describe('mid-turn contextUsage throttling', () => {
  it('throttles Claude mid-turn contextUsage turn-row rewrites while keeping live UI readings exact', () => {
    const tap = createTurnSink()
    let facts!: ClaudeContextFacts
    const turn = new ClaudeOpenTurn({
      sink: tap.sink,
      turnSuperseded: () => {},
      endOpenWork: () => {},
      takePendingContextUsage: (identity) => facts.takePendingForTurn(identity)
    })
    facts = new ClaudeContextFacts(turn, tap.sink)

    // Seed a known 200k window via an earlier turn settle (or 1M model hint).
    facts.modelWritten('claude-opus-5-5[1m]')
    turn.open(
      {
        turnId: 'turn-1',
        sessionId: 'claude-sess',
        userItemId: 'orca:u1',
        startedAt: 1_000
      },
      1_000
    )
    expect(tap.turnWrites()).toHaveLength(1) // turn open

    const assistantResponse = (inputTokens: number) => ({
      type: 'assistant',
      session_id: 'claude-sess',
      uuid: `msg-${inputTokens}`,
      message: {
        model: 'claude-opus-5-5[1m]',
        usage: { input_tokens: inputTokens, output_tokens: 100 }
      }
    })

    // First response on open turn persists immediately (turn open).
    facts.observeResponse(assistantResponse(100_000), 1_500)
    expect(tap.turnWrites()).toHaveLength(2)
    expect(tap.selectedUsage()?.usedTokens).toBe(100_000)

    // 10 small steps (+4,000 tokens each = +0.4% of 1M window, 1 s apart): none persist, live UI sees every one.
    for (let i = 1; i <= 10; i += 1) {
      facts.observeResponse(assistantResponse(100_000 + i * 4_000), 1_500 + i * 1_000)
      expect(tap.selectedUsage()?.usedTokens).toBe(100_000 + i * 4_000)
    }
    expect(tap.turnWrites()).toHaveLength(2)

    // Reaching +50,000 tokens (+5% of 1M window) persists immediately and clears live overlay.
    facts.observeResponse(assistantResponse(150_000), 12_000)
    expect(tap.turnWrites()).toHaveLength(3)
    expect(tap.liveUpdates.at(-1)).toBeNull()
    expect(tap.selectedUsage()?.usedTokens).toBe(150_000)

    // Small update 15 s later (>= 15,000 ms elapsed) persists.
    facts.observeResponse(assistantResponse(151_000), 27_000)
    expect(tap.turnWrites()).toHaveLength(4)

    // One more small update held in memory, then folded into the single settle write.
    facts.observeResponse(assistantResponse(153_000), 28_000)
    expect(tap.turnWrites()).toHaveLength(4)
    expect(tap.selectedUsage()?.usedTokens).toBe(153_000)

    facts.settle(
      { type: 'result', subtype: 'success', modelUsage: {} },
      { state: 'completed', outcome: 'success', completedAt: 29_000 }
    )
    // Turn settle adds only 1 write and persists the final 153,000 usage.
    expect(tap.turnWrites()).toHaveLength(5)
    expect(tap.liveUpdates.at(-1)).toBeNull()
    const finalTurn = tap.turnWrites().at(-1)
    expect(finalTurn?.state).toBe('completed')
    expect(finalTurn?.contextUsage?.used?.kind).toBe('estimate')
    expect(tap.selectedUsage()?.usedTokens).toBe(153_000)
    facts.dispose()
  })

  function claudeMidTurn(written: string, version = '2.1.304') {
    const tap = createTurnSink()
    const turn = new ClaudeOpenTurn({
      sink: tap.sink,
      turnSuperseded: () => {},
      endOpenWork: () => {}
    })
    const facts = new ClaudeContextFacts(turn, tap.sink)
    const model = 'claude-opus-5-5'
    const requests: { answer: (windowTokens: number, at: number) => void }[] = []
    facts.subscribeReportRequests((target, askedAt) => {
      requests.push({
        answer: (windowTokens, at) =>
          facts.recordReport(
            target,
            {
              model,
              usedTokens: 1_000,
              windowTokens,
              percentage: 0,
              capturedAt: at,
              categories: []
            },
            askedAt
          )
      })
    })
    const respond = (inputTokens: number, at: number, responseModel = model) => {
      const frame = {
        type: 'assistant',
        message: { model: responseModel, usage: { input_tokens: inputTokens } }
      }
      facts.observe(frame, at)
      facts.observeResponse(frame, at)
    }
    facts.modelWritten(written)
    facts.observe({ type: 'system', subtype: 'init', model, claude_code_version: version }, 1_000)
    turn.open({ turnId: 'turn-1', sessionId: 'claude', userItemId: 'u1', startedAt: 1_000 }, 1_000)
    return { tap, facts, requests, respond }
  }

  it.each([
    ['an older CLI', 'default', '2.1.303'],
    ['a model with a window hint', 'claude-opus-5-5[1m]', '2.1.304']
  ])('never asks %s for a window mid-turn', (_case, written, version) => {
    const { facts, requests, respond } = claudeMidTurn(written, version)
    respond(10_000, 2_000)
    expect(requests).toHaveLength(0)
    facts.dispose()
  })

  it('asks Claude once for the window a running turn lacks, keeping newer estimates', () => {
    const { tap, facts, requests, respond } = claudeMidTurn('default')
    respond(10_000, 2_000)
    respond(100_000, 3_000)
    expect(tap.selectedUsage()).toBeNull()
    expect(requests).toHaveLength(1)

    requests[0].answer(1_000_000, 4_000)
    expect(tap.selectedUsage()).toMatchObject({
      usedTokens: 100_000,
      windowTokens: 1_000_000,
      estimated: true
    })
    respond(120_000, 5_000)
    expect(requests).toHaveLength(1)
    expect(tap.selectedUsage()?.usedTokens).toBe(120_000)

    // The model-change check, not the mid-turn ask, forgets the window and asks again.
    respond(130_000, 6_000, 'claude-sonnet-5')
    expect(tap.selectedUsage()).toBeNull()
    expect(requests).toHaveLength(2)
    requests[1].answer(200_000, 7_000)
    respond(140_000, 8_000, 'claude-sonnet-5')
    expect(tap.selectedUsage()).toMatchObject({ usedTokens: 140_000, windowTokens: 200_000 })
    expect(requests).toHaveLength(2)
    facts.dispose()
  })

  it('keeps the response model across a mid-turn report so a new root model hides the ring', () => {
    const { tap, facts, requests, respond } = claudeMidTurn('default')
    respond(10_000, 2_000)
    requests[0].answer(1_000_000, 3_000)
    respond(150_000, 4_000, 'claude-sonnet-5')
    expect(tap.selectedUsage()).toBeNull()
    expect(requests).toHaveLength(2)
    facts.dispose()
  })

  it('throttles Codex mid-turn tokenUsage turn-row rewrites and persists final usage on settle or dispose', () => {
    const tap = createTurnSink()
    let clock = 1_000
    const translator = createCodexJournalTranslator({
      sink: tap.sink,
      sessionId: 'codex-sess',
      primaryThreadId: () => 'thread-1',
      now: () => clock
    })
    const notify = (method: string, params: unknown): CodexStructuredSessionEvent => ({
      type: 'notification',
      sessionId: 'codex-sess',
      threadId: 'thread-1',
      method,
      params,
      observedAt: clock
    })

    translator.handle(notify('turn/started', { turn: { id: 'turn-1' } }))
    expect(tap.turnWrites()).toHaveLength(1)

    const sendUsage = (usedTokens: number, turnId = 'turn-1', totalTokens = usedTokens * 2) =>
      translator.handle(
        notify('thread/tokenUsage/updated', {
          turnId,
          threadId: 'thread-1',
          tokenUsage: {
            last: { totalTokens: usedTokens },
            total: { totalTokens },
            modelContextWindow: 200_000
          }
        })
      )

    // First reading on turn open persists immediately.
    clock = 1_500
    sendUsage(20_000)
    expect(tap.turnWrites()).toHaveLength(2)
    expect(tap.selectedUsage()?.usedTokens).toBe(20_000)

    // Duplicate reading emits neither SQLite write nor ephemeral live update.
    const liveCountBeforeDup = tap.liveUpdates.length
    clock = 2_000
    sendUsage(20_000)
    expect(tap.turnWrites()).toHaveLength(2)
    expect(tap.liveUpdates).toHaveLength(liveCountBeforeDup)

    // 8 small updates (<5% of 200k = 10,000 tokens, <15 s): zero turn-row rewrites, live UI exact.
    for (let i = 1; i <= 8; i += 1) {
      clock = 2_000 + i * 1_000
      sendUsage(20_000 + i * 1_000)
      expect(tap.selectedUsage()?.usedTokens).toBe(20_000 + i * 1_000)
    }
    expect(tap.turnWrites()).toHaveLength(2)

    // +10,000 tokens (+5% of 200k window) persists.
    clock = 11_000
    sendUsage(30_000)
    expect(tap.turnWrites()).toHaveLength(3)
    expect(tap.liveUpdates.at(-1)).toBeNull()

    // Small update 15 s later (>=15,000 ms elapsed) persists.
    clock = 26_000
    sendUsage(31_000)
    expect(tap.turnWrites()).toHaveLength(4)

    // Small update held in memory, then folded into turn/completed single settle write.
    clock = 27_000
    sendUsage(32_500)
    expect(tap.turnWrites()).toHaveLength(4)
    expect(tap.selectedUsage()?.usedTokens).toBe(32_500)

    clock = 27_500
    translator.handle(
      notify('thread/tokenUsage/updated', {
        turnId: 'turn-1',
        threadId: 'thread-1',
        tokenUsage: { total: { totalTokens: 84_700 } }
      })
    )
    expect(tap.liveUpdates.at(-1)?.threadTotalTokens).toBe(84_700)
    expect(tap.selectedUsage()?.usedTokens).toBe(32_500)

    clock = 28_000
    translator.handle(notify('turn/completed', { turn: { id: 'turn-1', status: 'completed' } }))
    expect(tap.turnWrites()).toHaveLength(5)
    expect(tap.liveUpdates.at(-1)).toBeNull()
    const settled = tap.turnWrites().at(-1)
    expect(settled?.state).toBe('completed')
    expect(settled?.contextUsage?.used?.kind).toBe('report')
    expect(settled?.contextUsage?.threadTotalTokens).toBe(84_700)
    expect(tap.selectedUsage()?.usedTokens).toBe(32_500)

    // Second turn: mid-turn dispose (normal restart) flushes pending contextUsage.
    clock = 30_000
    translator.handle(notify('turn/started', { turn: { id: 'turn-2' } }))
    clock = 31_000
    sendUsage(40_000, 'turn-2')
    clock = 32_000
    sendUsage(42_000, 'turn-2')
    const beforeDispose = tap.turnWrites().length
    translator.dispose()
    expect(tap.turnWrites()).toHaveLength(beforeDispose + 1)
    expect(tap.selectedUsage()?.usedTokens).toBe(42_000)
  })

  it('flushes held usage on 15 s repeat, preserves newer Claude outputTokens, and persists before handoff close', () => {
    const tap = createTurnSink()
    let facts!: ClaudeContextFacts
    const turn = new ClaudeOpenTurn({
      sink: tap.sink,
      turnSuperseded: () => {},
      endOpenWork: () => {},
      takePendingContextUsage: (identity) => facts.takePendingForTurn(identity),
      onContextUsagePersisted: () => facts.clearLiveIfIdle()
    })
    facts = new ClaudeContextFacts(turn, tap.sink)
    facts.modelWritten('claude-opus-5-5[1m]')
    turn.open(
      { turnId: 'turn-1', sessionId: 'claude-sess', userItemId: 'orca:u1', startedAt: 1_000 },
      1_000
    )
    const msg = (inputTokens: number, outputTokens: number) => ({
      type: 'assistant',
      session_id: 'claude-sess',
      uuid: `m-${inputTokens}-${outputTokens}`,
      message: {
        model: 'claude-opus-5-5[1m]',
        usage: { input_tokens: inputTokens, output_tokens: outputTokens }
      }
    })

    facts.observeResponse(msg(100_000, 10), 1_000)
    facts.observeResponse(msg(102_000, 2), 2_000) // held
    facts.observeResponse(msg(102_000, 500), 3_000) // same inputTokens, newer outputTokens
    expect(tap.turnWrites()).toHaveLength(2)
    // Repeating held reading after 15 s persists it and clears live AFTER the turn write.
    tap.order.length = 0
    facts.observeResponse(msg(102_000, 500), 17_000)
    expect(tap.turnWrites()).toHaveLength(3)
    expect(tap.order).toEqual(['write:turn', 'live:clear'])
    const persisted = tap.turnWrites().at(-1)
    expect(
      persisted?.contextUsage?.used?.kind === 'estimate' &&
        persisted.contextUsage.used.usage.outputTokens
    ).toBe(500)

    // Held reading is flushed by sink drain BEFORE close (normal relay handoff).
    facts.observeResponse(msg(105_000, 800), 18_000)
    expect(tap.turnWrites()).toHaveLength(3)
    tap.drainAndClose()
    expect(tap.turnWrites()).toHaveLength(4)
    facts.dispose()
    expect(tap.turnWrites()).toHaveLength(4)

    // Codex relay handoff also flushes held reading before sink closes.
    const codexTap = createTurnSink()
    let clock = 1_000
    const codex = createCodexJournalTranslator({
      sink: codexTap.sink,
      sessionId: 'codex-handoff',
      primaryThreadId: () => 'thr-1',
      now: () => clock
    })
    const notify = (method: string, params: unknown): CodexStructuredSessionEvent => ({
      type: 'notification',
      sessionId: 'codex-handoff',
      threadId: 'thr-1',
      method,
      params,
      observedAt: clock
    })
    codex.handle(notify('turn/started', { turn: { id: 't1' } }))
    codex.handle(
      notify('thread/tokenUsage/updated', {
        turnId: 't1',
        tokenUsage: { last: { totalTokens: 20_000 }, modelContextWindow: 200_000 }
      })
    )
    clock = 2_000
    codex.handle(
      notify('thread/tokenUsage/updated', {
        turnId: 't1',
        tokenUsage: { last: { totalTokens: 21_000 }, modelContextWindow: 200_000 }
      })
    )
    expect(codexTap.turnWrites()).toHaveLength(2)
    codexTap.drainAndClose()
    expect(codexTap.turnWrites()).toHaveLength(3)
    codex.dispose()
    expect(codexTap.selectedUsage()?.usedTokens).toBe(21_000)
  })

  it('bounds stalled subscriber context updates and reconciles cursor-resume and catch-up snapshots', async () => {
    let releaseBlocked!: () => void
    const blocked = new Promise<void>((resolve) => {
      releaseBlocked = resolve
    })
    const emitted: (AgentSessionContextUsage | null)[] = []
    const lane = new SubscriberDeliveryLane({
      catchUp: async () => {},
      backgroundTasks: async () => {},
      contextUsage: async (next) => {
        emitted.push(next.contextUsage)
      },
      liveText: async () => {},
      mergeCatchUp: (pending) => pending,
      runnable: () => true,
      failed: () => {},
      now: () => 1_000
    })

    lane.ordered(() => blocked)
    await Promise.resolve()
    const makeUsage = (usedTokens: number, capturedAt: number): AgentSessionContextUsage => ({
      used: {
        kind: 'report',
        model: 'unknown',
        usedTokens,
        windowTokens: 200_000,
        percentage: Math.round((usedTokens / 200_000) * 100),
        categories: [],
        capturedAt
      }
    })
    for (let i = 0; i < 100; i += 1) {
      lane.contextUsage({
        contextUsage: makeUsage(20_000 + i * 100, 1_000 + i),
        hostNow: 1_000 + i
      })
    }
    expect(lane.retention(1_000, new Set()).pending).toBe(2)
    releaseBlocked()
    await vi.waitFor(() => {
      expect(emitted).toHaveLength(1)
    })
    expect(emitted[0]?.used?.kind === 'report' && emitted[0].used.usedTokens).toBe(29_900)

    // Delivery opened() restates null when no live reading is active.
    const openedValues: (AgentSessionContextUsage | null)[] = []
    const subscriber: Subscriber = {
      sessionId: 's1',
      id: 'sub-1',
      emit: () => {},
      cursor: { epoch: 'ep-1', sequence: 1 },
      fence: 1,
      boundedFrames: false,
      readsCurrentRequests: false,
      snapshotCatchUp: true
    }
    const delivery = new AgentSessionContextUsageDelivery({
      subscribers: () => [subscriber],
      send: (_sub, usage) => openedValues.push(usage),
      now: () => 2_000
    })
    delivery.opened(subscriber)
    expect(openedValues).toEqual([null])

    // Reducer preserves valid liveContextUsage across same-epoch catch-up snapshots and clears on cursor-resume open.
    const basePage = {
      sessionId: 's1',
      epoch: 'ep-1',
      direction: 'tail' as const,
      liveCursor: { epoch: 'ep-1', sequence: 1 },
      window: {
        oldest: null,
        newest: null,
        nextCursor: { epoch: 'ep-1', sequence: 1 }
      },
      items: [],
      removedItemIds: [],
      submissions: [],
      hasOlder: false,
      hasNewer: false
    }
    let state = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
      type: 'event',
      opensSubscription: true,
      event: { type: 'snapshot', sessionId: 's1', fence: 1, page: basePage }
    })
    state = reduceStructuredAgentSession(state, {
      type: 'event',
      event: {
        type: 'batch',
        sessionId: 's1',
        fence: 1,
        batch: {
          cursor: { epoch: 'ep-1', sequence: 2 },
          items: [],
          removedItemIds: [],
          submissions: []
        },
        contextUsage: makeUsage(21_000, 2_000)
      }
    })
    expect(
      state.liveContextUsage?.used?.kind === 'report' && state.liveContextUsage.used.usedTokens
    ).toBe(21_000)

    // Same-epoch catch-up snapshot preserves liveContextUsage.
    state = reduceStructuredAgentSession(state, {
      type: 'event',
      event: {
        type: 'snapshot',
        sessionId: 's1',
        fence: 1,
        page: { ...basePage, liveCursor: { epoch: 'ep-1', sequence: 3 } }
      }
    })
    expect(
      state.liveContextUsage?.used?.kind === 'report' && state.liveContextUsage.used.usedTokens
    ).toBe(21_000)

    // Cursor-resume reconnect batch without contextUsage clears stale liveContextUsage.
    state = reduceStructuredAgentSession(state, {
      type: 'event',
      opensSubscription: true,
      event: {
        type: 'batch',
        sessionId: 's1',
        fence: 1,
        batch: {
          cursor: { epoch: 'ep-1', sequence: 4 },
          items: [],
          removedItemIds: [],
          submissions: []
        }
      }
    })
    expect(state.liveContextUsage).toBeNull()
  })

  it('caps Codex latestByTurn retention at 64 on both unknown-window and report branches and clears on settle/dispose', () => {
    const tap = createTurnSink()
    const tracker = new CodexContextUsageTracker(tap.sink)
    let currentTurnId: string | null = null
    const activeTurns = {
      current: () => currentTurnId,
      has: () => true
    }
    const sessionId = 'codex-cap'
    const threadId = 'thr-cap'
    const attributionFor = (_threadId: string, turnId: string | null) => ({
      turnScope: turnId
        ? {
            kind: 'turn' as const,
            turnItemId: agentJournalItemKey(codexTurnLifecycleIdentity(sessionId, turnId))
          }
        : { kind: 'thread' as const }
    })

    // 100 unsettled turns on the unknown-window branch (no modelContextWindow).
    for (let i = 0; i < 100; i += 1) {
      const turnId = `unk-${i}`
      currentTurnId = turnId
      tracker.record({
        activeTurns,
        attributionFor,
        threadId,
        params: { turnId, tokenUsage: { last: { totalTokens: 10_000 + i } } },
        capturedAt: 1_000 + i
      })
    }
    let retainedUnknown = 0
    for (let i = 0; i < 100; i += 1) {
      if (tracker.forTurn(sessionId, `unk-${i}`) !== undefined) {
        retainedUnknown += 1
      }
    }
    expect(retainedUnknown).toBe(64)
    expect(tracker.forTurn(sessionId, 'unk-0')).toBeUndefined()
    expect(tracker.forTurn(sessionId, 'unk-99')?.used?.kind).toBe('unknown')

    // Settling removes retained turns; report branch also caps at 64.
    for (let i = 36; i < 100; i += 1) {
      tracker.turnSettled(
        agentJournalItemKey(codexTurnLifecycleIdentity(sessionId, `unk-${i}`)),
        true
      )
    }
    expect(tracker.forTurn(sessionId, 'unk-99')).toBeUndefined()

    for (let i = 0; i < 100; i += 1) {
      const turnId = `rep-${i}`
      currentTurnId = turnId
      tracker.record({
        activeTurns,
        attributionFor,
        threadId,
        params: {
          turnId,
          tokenUsage: { last: { totalTokens: 20_000 + i }, modelContextWindow: 200_000 }
        },
        capturedAt: 2_000 + i
      })
    }
    let retainedReport = 0
    for (let i = 0; i < 100; i += 1) {
      if (tracker.forTurn(sessionId, `rep-${i}`) !== undefined) {
        retainedReport += 1
      }
    }
    expect(retainedReport).toBe(64)
    expect(tracker.forTurn(sessionId, 'rep-0')).toBeUndefined()
    expect(tracker.forTurn(sessionId, 'rep-99')?.used?.kind).toBe('report')

    // Mixed-branch eviction: active turn with throttled report evicted from latestByTurn by 64 unknown-window turns
    // still resolves its held report via forTurn() so settlement never drops it.
    currentTurnId = 'active-held'
    tracker.record({
      activeTurns,
      attributionFor,
      threadId,
      params: {
        turnId: 'active-held',
        tokenUsage: { last: { totalTokens: 20_000 }, modelContextWindow: 200_000 }
      },
      capturedAt: 3_000
    })
    tracker.record({
      activeTurns,
      attributionFor,
      threadId,
      params: {
        turnId: 'active-held',
        tokenUsage: { last: { totalTokens: 21_000 }, modelContextWindow: 200_000 }
      },
      capturedAt: 4_000
    })
    for (let i = 0; i < 64; i += 1) {
      const turnId = `evict-${i}`
      currentTurnId = turnId
      tracker.record({
        activeTurns,
        attributionFor,
        threadId,
        params: { turnId, tokenUsage: { last: { totalTokens: 10_000 + i } } },
        capturedAt: 5_000 + i
      })
    }
    const recovered = tracker.forTurn(sessionId, 'active-held')
    expect(recovered?.used?.kind === 'report' && recovered.used.usedTokens).toBe(21_000)

    tracker.dispose()
    expect(tracker.forTurn(sessionId, 'rep-99')).toBeUndefined()
    expect(tracker.forTurn(sessionId, 'active-held')).toBeUndefined()
  })

  it('delivers context-only updates and clears across subscribers with zero queue/work reads', async () => {
    const journal = await journals.open({
      identity: {
        sessionId: SESSION,
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle('provider-ctx-fanout', null)
      },
      stateDirectory: join(fixture.root, `${SESSION}-ctx-fanout`)
    })
    let queueReads = 0
    const subscribers = new AgentSessionSubscribers({
      readQueuePublication: async () => {
        queueReads += 1
        return { queuedMessages: [], queuePause: null, nextQueuedMessageId: null }
      }
    })
    const received: AgentSessionSubscribeEvent[][] = [[], [], []]
    const closers = received.map((bucket, index) =>
      subscribers.open({
        id: `sub-${index}`,
        sessionId: SESSION,
        journal,
        fence: 1,
        emit: (event) => bucket.push(event)
      })
    )
    const contextEventsOf = (bucket: AgentSessionSubscribeEvent[]) =>
      bucket
        .filter((ev) => ev.type === 'batch' && ev.contextUsage !== undefined)
        .map((ev) => (ev.type === 'batch' ? ev.contextUsage : undefined))

    await vi.waitFor(() => {
      for (const bucket of received) {
        expect(contextEventsOf(bucket)).toEqual([null])
      }
    })
    const queueReadsAfterOpen = queueReads

    const reading: AgentSessionContextUsage = {
      used: {
        kind: 'report',
        model: 'unknown',
        usedTokens: 45_000,
        windowTokens: 200_000,
        percentage: 23,
        categories: [],
        capturedAt: 5_000
      }
    }
    subscribers.contextUsage.publish(SESSION, reading)
    await vi.waitFor(() => {
      for (const bucket of received) {
        expect(contextEventsOf(bucket).at(-1)).toEqual(reading)
      }
    })
    subscribers.contextUsage.publish(SESSION, null)
    await vi.waitFor(() => {
      for (const bucket of received) {
        expect(contextEventsOf(bucket)).toHaveLength(3)
        expect(contextEventsOf(bucket).at(-1)).toBeNull()
      }
    })

    expect(queueReads - queueReadsAfterOpen).toBe(0)
    for (const close of closers) {
      close()
    }
  })
})
