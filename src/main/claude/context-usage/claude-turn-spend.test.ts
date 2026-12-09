import { describe, expect, it } from 'vitest'
import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { resolveAgentJournalTurnRowWrite } from '../../native-chat/agent-session-timeline/agent-journal-turn-row-revision'
import { PiRpcContextUsage } from '../../pi/rpc/rpc-context-usage'
import { ClaudeContextFacts } from './claude-context-facts'
import type { ClaudeOpenTurn } from '../structured/turns/claude-open-turn'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'

describe('persisted per-turn spend accumulation and report preservation', () => {
  it('accumulates distinct root Claude responses per turn, deduplicates same message id, and finalizes from result.usage', () => {
    const identity: AgentJournalItemIdentity = {
      provider: 'claude',
      sessionId: 'sess-1',
      uuid: 'turn-1'
    }
    const writes: AgentSessionContextUsage[] = []
    const liveUpdates: (AgentSessionContextUsage | null)[] = []
    let settledUsage: AgentSessionContextUsage | undefined

    const openTurn = {
      id: 'turn-1',
      identity,
      settle: (_end: unknown, usage?: AgentSessionContextUsage) => {
        settledUsage = usage
      }
    } as unknown as ClaudeOpenTurn

    const sink = {
      setContextUsage: (usage: AgentSessionContextUsage | null) => {
        liveUpdates.push(usage)
      },
      tryReviseResolvedItemAndPublish: (
        _bytes: number,
        resolution: { kind: string; write?: { contextUsage?: AgentSessionContextUsage } }
      ) => {
        if (resolution.write?.contextUsage) {
          writes.push(resolution.write.contextUsage)
        }
        return true
      }
    } as unknown as StructuredAgentSessionEventSink

    const facts = new ClaudeContextFacts(openTurn, sink)

    // Response 1 (tool_use): 100 input + 10 output
    facts.observeResponse(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          id: 'msg_1',
          model: 'claude-sonnet-4-5',
          usage: {
            input_tokens: 100,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 10
          }
        }
      },
      1_000
    )

    // Repeated block for the same msg_1 replaces rather than double-counting.
    facts.observeResponse(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          id: 'msg_1',
          model: 'claude-sonnet-4-5',
          usage: {
            input_tokens: 100,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 10
          }
        }
      },
      1_050
    )

    // Response 2 (post-tool answer): 200 input + 20 output -> accumulated turnSpend = 300 input + 30 output (330 total)
    facts.observeResponse(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          id: 'msg_2',
          model: 'claude-sonnet-4-5',
          usage: {
            input_tokens: 200,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 20
          }
        }
      },
      2_000
    )

    const observedFacts = [
      ...writes,
      ...liveUpdates.filter((u): u is AgentSessionContextUsage => u !== null)
    ]
    const latestTurnSpend = observedFacts.at(-1)?.turnSpend
    expect(latestTurnSpend).toEqual({
      inputTokens: 300,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 30
    })

    // Authoritative result.usage at settle captures final message_delta output tokens across all calls.
    facts.settle(
      {
        type: 'result',
        usage: {
          input_tokens: 300,
          cache_creation_input_tokens: 50,
          cache_read_input_tokens: 120,
          output_tokens: 45
        }
      },
      { state: 'completed', completedAt: 3_000, outcome: 'success' }
    )
    expect(settledUsage?.turnSpend).toEqual({
      inputTokens: 300,
      cacheCreationInputTokens: 50,
      cacheReadInputTokens: 120,
      outputTokens: 45
    })
  })

  it('preserves persisted turnSpend when a later /context report replaces contextUsage.used', () => {
    const identity: AgentJournalItemIdentity = {
      provider: 'claude',
      sessionId: 'sess-1',
      uuid: 'turn-report'
    }
    const itemId = agentJournalItemKey(identity)
    const existingRow: AgentJournalTurnItem = {
      kind: 'turn',
      turnId: 'turn-report',
      state: 'completed',
      contextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 2_000,
          usage: {
            inputTokens: 200,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 20
          }
        },
        turnSpend: {
          inputTokens: 300,
          cacheCreationInputTokens: 50,
          cacheReadInputTokens: 120,
          outputTokens: 45
        }
      }
    }

    const revised = resolveAgentJournalTurnRowWrite(
      {
        itemBody: (id) => (id === itemId ? existingRow : null),
        newestTurn: () => ({
          itemId,
          revision: 1,
          sequence: 1,
          observedAt: 2_000,
          body: existingRow
        }),
        contextWindowHeld: () => true
      },
      { identity },
      {
        contextUsage: {
          used: {
            kind: 'report',
            model: 'claude-sonnet-4-5',
            usedTokens: 12_000,
            windowTokens: 200_000,
            percentage: 6,
            categories: [],
            capturedAt: 4_000
          },
          window: { tokens: 200_000, capturedAt: 4_000 }
        }
      },
      64 * 1024
    )

    expect(revised?.body.contextUsage?.used?.kind).toBe('report')
    expect(revised?.body.contextUsage?.turnSpend).toEqual({
      inputTokens: 300,
      cacheCreationInputTokens: 50,
      cacheReadInputTokens: 120,
      outputTokens: 45
    })
  })

  it('accumulates distinct Pi RPC assistant responses per turn and resets on turn end', () => {
    const pi = new PiRpcContextUsage()
    const first = pi.live({ input: 100, output: 10, cacheRead: 0, cacheWrite: 0 }, 1_000, 1)
    const second = pi.live({ input: 200, output: 20, cacheRead: 50, cacheWrite: 10 }, 2_000, 2)
    expect(first[0]?.type).toBe('context.usage')
    expect(second[0]?.type === 'context.usage' ? second[0].usage.turnSpend : null).toEqual({
      inputTokens: 300,
      outputTokens: 30,
      cacheReadInputTokens: 50,
      cacheCreationInputTokens: 10
    })

    pi.resetTurnSpend()
    const nextTurn = pi.live({ input: 40, output: 5, cacheRead: 0, cacheWrite: 0 }, 3_000, 3)
    expect(nextTurn[0]?.type === 'context.usage' ? nextTurn[0].usage.turnSpend : null).toEqual({
      inputTokens: 40,
      outputTokens: 5,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0
    })
  })

  it('uses fallback spend only for the matching turn id and never leaks an earlier turn onto a zero-usage failure', () => {
    let activeTurnId = 'turn-a'
    const settledUsages: (AgentSessionContextUsage | undefined)[] = []
    const openTurn = {
      get id() {
        return activeTurnId
      },
      get identity(): AgentJournalItemIdentity {
        return { provider: 'claude', sessionId: 'sess-leak', uuid: activeTurnId }
      },
      settle: (_end: unknown, usage?: AgentSessionContextUsage) => {
        settledUsages.push(usage)
      }
    } as unknown as ClaudeOpenTurn
    const sink = {
      setContextUsage: () => {},
      tryReviseResolvedItemAndPublish: () => true
    } as unknown as StructuredAgentSessionEventSink

    const facts = new ClaudeContextFacts(openTurn, sink)

    // Turn A records 110 tokens and ends via direct idle/supersession without ClaudeContextFacts.settle().
    facts.observeResponse(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          id: 'msg_a1',
          model: 'claude-sonnet-4-5',
          usage: {
            input_tokens: 100,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 10
          }
        }
      },
      1_000
    )

    // Turn B fails before any assistant response with zero result usage -> must not inherit turn A's 110 tokens.
    activeTurnId = 'turn-b'
    facts.settle(
      {
        type: 'result',
        usage: {
          input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 0
        }
      },
      { state: 'completed', completedAt: 2_000, outcome: 'failure' }
    )
    expect(settledUsages.at(-1)?.turnSpend).toBeUndefined()

    // Same-turn fallback still applies when turn C settles with zero/missing result usage.
    activeTurnId = 'turn-c'
    facts.observeResponse(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          id: 'msg_c1',
          model: 'claude-sonnet-4-5',
          usage: {
            input_tokens: 80,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 15
          }
        }
      },
      3_000
    )
    facts.settle({ type: 'result' }, { state: 'completed', completedAt: 3_500, outcome: 'success' })
    expect(settledUsages.at(-1)?.turnSpend).toEqual({
      inputTokens: 80,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 15
    })
    expect(settledUsages.at(-1)?.turnSpendCapturedAt).toBe(3_500)

    // Nonzero authoritative result.usage still applies on turn D even if no prior response was observed.
    activeTurnId = 'turn-d'
    facts.settle(
      {
        type: 'result',
        usage: {
          input_tokens: 60,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 12
        }
      },
      { state: 'completed', completedAt: 4_000, outcome: 'success' }
    )
    expect(settledUsages.at(-1)?.turnSpend).toEqual({
      inputTokens: 60,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 12
    })
  })
})
