import { describe, expect, it } from 'vitest'
import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { selectStructuredAgentContextUsage } from '../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalTurnItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { resolveAgentJournalTurnRowWrite } from './agent-journal-turn-row-revision'
import type { StructuredAgentSessionEventSink } from '../agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { ClaudeContextFacts } from '../../claude/context-usage/claude-context-facts'
import { ClaudeOpenTurn } from '../../claude/structured/turns/claude-open-turn'
import { createCodexJournalTranslator } from '../../codex/structured/journal/codex-structured-journal-translation'
import type { CodexStructuredSessionEvent } from '../../codex/structured/session-lifecycle/codex-structured-session-state'

function createTurnSink() {
  const rows = new Map<string, AgentJournalRenderItem>()
  const writes: { itemId: string; body: AgentJournalItemBody }[] = []
  const liveUpdates: (AgentSessionContextUsage | null)[] = []
  let sequence = 0
  let currentLive: AgentSessionContextUsage | null = null

  const applyRow = (itemId: string, body: AgentJournalItemBody): void => {
    const prior = rows.get(itemId)
    sequence += 1
    writes.push({ itemId, body })
    rows.set(itemId, {
      itemId,
      revision: (prior?.revision ?? 0) + 1,
      sequence: prior?.sequence ?? sequence,
      observedAt: prior?.observedAt ?? 1,
      body
    })
  }

  const sink: StructuredAgentSessionEventSink = {
    appendItem: (identity, body) => applyRow(agentJournalItemKey(identity), body),
    tryAppendItem: (identity, body) => {
      applyRow(agentJournalItemKey(identity), body)
      return { accepted: true }
    },
    appendTombstone: () => {},
    publish: () => {},
    tryPublish: () => ({ accepted: true }),
    setContextUsage: (usage) => {
      currentLive = usage
      liveUpdates.push(usage)
    },
    appendLifecycleBatch: (_settlementId, mutations) => {
      for (const mutation of mutations) {
        if (mutation.kind === 'item') {
          applyRow(agentJournalItemKey(mutation.identity), mutation.body)
        }
      }
      return { accepted: true }
    },
    tryAppendLifecycleBatch: (_settlementId, mutations) => {
      for (const mutation of mutations) {
        if (mutation.kind === 'item') {
          applyRow(agentJournalItemKey(mutation.identity), mutation.body)
        }
      }
      return { accepted: true }
    },
    tryReviseResolvedItem: (reservedBytes, resolution) => {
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
    rows,
    turnWrites: () => writes.filter((w) => w.body.kind === 'turn'),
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
    const finalTurn = tap.turnWrites().at(-1)?.body as AgentJournalTurnItem
    expect(finalTurn.state).toBe('completed')
    expect(finalTurn.contextUsage?.used?.kind).toBe('estimate')
    expect(tap.selectedUsage()?.usedTokens).toBe(153_000)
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

    const sendUsage = (totalTokens: number, turnId = 'turn-1', window = 200_000) =>
      translator.handle(
        notify('thread/tokenUsage/updated', {
          turnId,
          tokenUsage: { last: { totalTokens }, modelContextWindow: window }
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

    clock = 28_000
    translator.handle(notify('turn/completed', { turn: { id: 'turn-1', status: 'completed' } }))
    expect(tap.turnWrites()).toHaveLength(5)
    expect(tap.liveUpdates.at(-1)).toBeNull()
    const settled = tap.turnWrites().at(-1)?.body as AgentJournalTurnItem
    expect(settled.state).toBe('completed')
    expect(settled.contextUsage?.used?.kind).toBe('report')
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
})
