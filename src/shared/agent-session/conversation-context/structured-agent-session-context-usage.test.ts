import { describe, expect, it } from 'vitest'
import type { AgentSessionContextUsage } from './agent-session-context-usage'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { selectStructuredAgentContextUsage } from './structured-agent-session-context-usage'

function turnItem(
  sequence: number,
  contextUsage: AgentSessionContextUsage
): AgentJournalRenderItem {
  return {
    itemId: `turn-${sequence}`,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'turn',
      turnId: `turn-${sequence}`,
      state: 'completed',
      outcome: 'success',
      userItemId: `user-${sequence}`,
      startedAt: sequence,
      requestedAt: sequence,
      completedAt: sequence,
      contextUsage
    }
  }
}

describe('context usage bound to the model that produced it', () => {
  it('measures an occupancy against the window of its own model', () => {
    const usage = selectStructuredAgentContextUsage(
      [
        turnItem(10, {
          window: { tokens: 512_000, capturedAt: 10, model: 'magpie/codex/gpt-6.2-sol' },
          used: {
            kind: 'estimate',
            usage: {
              inputTokens: 292_938,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 0
            },
            capturedAt: 10,
            model: 'magpie/codex/gpt-6.2-sol',
            windowTokens: 512_000
          }
        })
      ],
      undefined,
      undefined,
      undefined
    )
    expect(usage?.usedTokens).toBe(292_938)
    expect(usage?.windowTokens).toBe(512_000)
    expect(usage?.percentage).toBe(57)
    expect(usage?.model).toBe('magpie/codex/gpt-6.2-sol')
  })

  it('keeps a late turn of the previous model from measuring the new model’s window', () => {
    const usage = selectStructuredAgentContextUsage(
      [
        turnItem(10, {
          window: { tokens: 512_000, capturedAt: 10, model: 'magpie/codex/gpt-6.2-sol' },
          used: {
            kind: 'estimate',
            usage: {
              inputTokens: 292_938,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 0
            },
            capturedAt: 10,
            model: 'magpie/codex/gpt-6.2-sol',
            windowTokens: 512_000
          }
        }),
        // The switch: the new model's window arrives on its own row.
        turnItem(20, {
          window: { tokens: 272_000, capturedAt: 20, model: 'magpie/group/deep-think' }
        })
      ],
      undefined,
      undefined,
      undefined
    )
    expect(usage?.windowTokens).toBe(512_000)
    expect(usage?.model).toBe('magpie/codex/gpt-6.2-sol')
    expect(usage?.percentage).toBe(57)
  })

  it('refuses to measure an occupancy against another model’s window', () => {
    const usage = selectStructuredAgentContextUsage(
      [
        turnItem(10, {
          window: { tokens: 272_000, capturedAt: 10, model: 'magpie/group/deep-think' },
          used: {
            kind: 'estimate',
            usage: {
              inputTokens: 292_938,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 0
            },
            capturedAt: 10,
            model: 'magpie/codex/gpt-6.2-sol'
          }
        })
      ],
      undefined,
      undefined,
      undefined
    )
    expect(usage).toBeNull()
  })

  it('measures a replayed old turn against its own window after a restart', () => {
    const usage = selectStructuredAgentContextUsage(
      [
        // The restart replayed the rows: the newest window names the model just picked.
        turnItem(20, {
          window: { tokens: 258_400, capturedAt: 20, model: 'magpie/group/deep-think' }
        }),
        // The newest usage still belongs to the model that produced it.
        turnItem(10, {
          window: { tokens: 486_400, capturedAt: 10, model: 'magpie/codex/gpt-6.2-sol' },
          used: {
            kind: 'estimate',
            usage: {
              inputTokens: 292_938,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 0
            },
            capturedAt: 10,
            model: 'magpie/codex/gpt-6.2-sol',
            windowTokens: 486_400
          }
        })
      ],
      undefined,
      undefined,
      undefined
    )
    expect(usage?.windowTokens).toBe(486_400)
    expect(usage?.model).toBe('magpie/codex/gpt-6.2-sol')
    expect(usage?.percentage).toBe(60)
  })

  it('reports no number when the usage names no window to measure against', () => {
    const usage = selectStructuredAgentContextUsage(
      [
        turnItem(10, {
          used: {
            kind: 'estimate',
            usage: {
              inputTokens: 292_938,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 0
            },
            capturedAt: 10
          }
        })
      ],
      undefined,
      undefined,
      undefined
    )
    expect(usage).toBeNull()
  })

  it('refuses to measure an untagged occupancy against a named model’s window', () => {
    const usage = selectStructuredAgentContextUsage(
      [
        // An occupancy from before this change names no model and carries no window of its own.
        turnItem(10, {
          used: {
            kind: 'estimate',
            usage: {
              inputTokens: 292_938,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 0
            },
            capturedAt: 10
          }
        }),
        // The window that arrived later names another model; it does not measure this occupancy.
        turnItem(20, {
          window: { tokens: 272_000, capturedAt: 20, model: 'magpie/group/deep-think' }
        })
      ],
      undefined,
      undefined,
      undefined
    )
    expect(usage).toBeNull()
  })

  it('keeps the model a report names', () => {
    const usage = selectStructuredAgentContextUsage(
      [
        turnItem(10, {
          used: {
            kind: 'report',
            model: 'codex/gpt-6.2-sol',
            usedTokens: 30_835,
            windowTokens: 486_400,
            percentage: 6,
            categories: [],
            capturedAt: 10
          }
        })
      ],
      undefined,
      undefined,
      undefined
    )
    expect(usage?.model).toBe('codex/gpt-6.2-sol')
    expect(usage?.windowTokens).toBe(486_400)
  })
})
