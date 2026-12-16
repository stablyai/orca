import { describe, expect, it } from 'vitest'
import { isAgentSessionReplyBoundary } from '../../../shared/agent-session/journal/agent-session-reply-boundary'
import { foldToolMessages } from '../../../shared/native-chat/tools/native-chat-tool-fold'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '../../../shared/native-chat/transcript/folding/native-chat-turn-fold'
import { NATIVE_CHAT_ADVISOR_PRESENTATION } from '../../../shared/native-chat/transcript/notices/native-chat-notice'
import {
  decodeOmpChatTranscriptLine,
  decodeOmpTranscriptLine,
  displayedCustomMessageBlocks
} from './transcript-line-decoders-omp'

describe('decodeOmpTranscriptLine', () => {
  it('decodes an advisor card as an advisor aside from its notes', () => {
    const line = JSON.stringify({
      type: 'custom_message',
      id: 'a1',
      customType: 'advisor',
      display: true,
      content: '<advisory>check callers</advisory>',
      details: { notes: [{ advisor: 'Reviewer', severity: 'concern', note: 'check callers' }] }
    })
    expect(decodeOmpTranscriptLine(line, 'fallback')?.blocks).toEqual([
      {
        type: 'text',
        text: 'Reviewer (concern): check callers',
        presentation: NATIVE_CHAT_ADVISOR_PRESENTATION
      }
    ])
  })

  it('preserves callId on toolCall and toolResult blocks for pairing in imported history', () => {
    const callLine = JSON.stringify({
      type: 'message',
      id: 'm1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'call_42',
            name: 'bash',
            arguments: { command: 'ls -la' }
          }
        ]
      }
    })
    const resultLine = JSON.stringify({
      type: 'message',
      id: 'm2',
      message: {
        role: 'toolResult',
        toolCallId: 'call_42',
        toolName: 'bash',
        content: [{ type: 'text', text: 'README.md' }],
        isError: false
      }
    })
    expect(decodeOmpTranscriptLine(callLine, 'fallback')?.blocks).toEqual([
      {
        type: 'tool-call',
        name: 'bash',
        input: { command: 'ls -la' },
        callId: 'call_42'
      }
    ])
    expect(decodeOmpTranscriptLine(resultLine, 'fallback')?.blocks).toEqual([
      {
        type: 'tool-result',
        output: 'README.md',
        callId: 'call_42'
      }
    ])
  })
})

describe('decodeOmpChatTranscriptLine', () => {
  it('decodes developer todo_reminder as a reply boundary so the pre-reminder answer stays visible when settled', () => {
    const lines = [
      JSON.stringify({
        type: 'message',
        id: 'u1',
        message: { role: 'user', content: [{ type: 'text', text: 'Optimize everything.' }] }
      }),
      JSON.stringify({
        type: 'message',
        id: 'a1',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Full optimization report.' }],
          stopReason: 'stop'
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 'd1',
        message: {
          role: 'developer',
          content: [
            {
              type: 'text',
              text: '<system-reminder>\nYou stopped with 1 incomplete todo item(s):\n- Phase 4\n  - Run tests\n</system-reminder>'
            }
          ],
          attribution: 'agent'
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 'a2',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'c1', name: 'todo', arguments: { op: 'done' } }],
          stopReason: 'toolUse'
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 't1',
        message: {
          role: 'toolResult',
          toolCallId: 'c1',
          content: [{ type: 'text', text: 'Remaining items: none.' }]
        }
      }),
      JSON.stringify({
        type: 'message',
        id: 'a3',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'All 7/7 tasks complete.' }],
          stopReason: 'stop'
        }
      })
    ]

    const decoded = lines
      .map((line, index) => decodeOmpChatTranscriptLine(line, `m${index}`))
      .filter((row): row is NonNullable<typeof row> => row !== null)
    const reminderRow = decoded.find((row) => row.id === 'd1')
    expect(reminderRow && isAgentSessionReplyBoundary(reminderRow)).toBe(true)
    // Worker reads keep the reminder's words.
    expect(decodeOmpTranscriptLine(lines[2], 'm2')?.blocks).toEqual([
      {
        type: 'text',
        text: '<system-reminder>\nYou stopped with 1 incomplete todo item(s):\n- Phase 4\n  - Run tests\n</system-reminder>'
      }
    ])

    const afterToolFold = foldToolMessages(decoded)
    const fold = nativeChatTurnFold({
      rows: afterToolFold.map((row) => nativeChatTurnFoldRow(row, 'u1', undefined)),
      settledTurnKeys: new Set(['u1']),
      expandedTurnKeys: new Set()
    })
    const visibleIds = afterToolFold
      .filter((row, index) => !fold.foldedRows.has(index) && !isAgentSessionReplyBoundary(row))
      .map((row) => row.id)
    expect(visibleIds).toEqual(['u1', 'a1', 'a3'])
  })

  it('keeps non-reminder developer system reminders as plain system rows without creating a reply boundary', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'd2',
      message: {
        role: 'developer',
        content: [
          {
            type: 'text',
            text: '<system-reminder reason="rule_violation" rule="ts-no-any">Avoid any.</system-reminder>'
          }
        ]
      }
    })
    const decoded = decodeOmpChatTranscriptLine(line, 'fallback')
    expect(decoded?.role).toBe('system')
    expect(decoded && isAgentSessionReplyBoundary(decoded)).toBe(false)
  })
})

describe('displayedCustomMessageBlocks pi-goal compaction', () => {
  const goal = {
    version: 1,
    id: '1770000000000-abc123',
    objective: 'Improve benchmark coverage until the suite has strong evidence',
    status: 'active',
    tokenBudget: 50000,
    tokensUsed: 12500,
    timeUsedSeconds: 5400,
    createdAt: 1770000000000,
    updatedAt: 1770009000000
  }

  const continuationRecord = () => {
    const record: {
      type: string
      id: string
      customType: string
      display: boolean
      content: string
      details: unknown
    } = {
      type: 'custom_message',
      id: 'g1',
      customType: 'pi-goal-event',
      display: true,
      content:
        'Continue pursuing the active goal.\n\n## Goal\n\nImprove benchmark coverage until the suite has strong evidence\n\n- Time spent pursuing goal: 5400 seconds\n- Tokens used: 12500\n- Token budget: 50000\n\nAudit completion with real evidence before calling update_goal.',
      details: { kind: 'continuation', goal, timestamp: 1770009000123 }
    }
    return record
  }

  it('collapses a pi-goal continuation event to a compact one-line status, not the raw prompt', () => {
    const blocks = displayedCustomMessageBlocks(continuationRecord())
    expect(blocks).toEqual([
      {
        type: 'text',
        text: 'pi-goal: continuing — Improve benchmark coverage until the suite has strong evidence (12.5K / 50K tokens)',
        presentation: 'pi-goal'
      }
    ])
  })

  it('reports budget-limited events without leaking the full budget-stop prompt', () => {
    const record = continuationRecord()
    record.details = {
      kind: 'budget_limited',
      goal: { ...goal, status: 'budget_limited', tokensUsed: 50000 },
      timestamp: 1770010000000
    }
    const blocks = displayedCustomMessageBlocks(record)
    expect(blocks).toHaveLength(1)
    expect(JSON.stringify(blocks)).not.toContain('Wrap up this turn soon')
    expect(JSON.stringify(blocks)).toContain('budget reached')
  })

  it('compacts completion events to status and usage', () => {
    const record = continuationRecord()
    record.details = {
      kind: 'complete',
      goal: { ...goal, status: 'complete' },
      timestamp: 1770011000000
    }
    const blocks = displayedCustomMessageBlocks(record)
    expect(JSON.stringify(blocks)).not.toContain('update_goal')
    expect(JSON.stringify(blocks)).toContain('achieved')
  })

  it('falls back to raw content when pi-goal details are missing', () => {
    const record = continuationRecord()
    record.details = undefined
    const blocks = displayedCustomMessageBlocks(record)
    expect(blocks).toEqual([{ type: 'text', text: record.content }])
  })

  it('falls back to raw content when the goal state is not a goal state object', () => {
    const record = continuationRecord()
    record.details = { kind: 'continuation', goal: { tokensUsed: 'many' }, timestamp: 1 }
    const blocks = displayedCustomMessageBlocks(record)
    expect(blocks).toEqual([{ type: 'text', text: record.content }])
  })

  it('leaves other custom message types untouched', () => {
    const record = continuationRecord()
    record.customType = 'something-else'
    const blocks = displayedCustomMessageBlocks(record)
    expect(blocks).toEqual([{ type: 'text', text: record.content }])
  })

  it('summarizes pi-goal events without a budget using elapsed time', () => {
    const record = continuationRecord()
    record.details = { kind: 'resumed', goal: { ...goal, tokenBudget: null }, timestamp: 1 }
    const blocks = displayedCustomMessageBlocks(record)
    expect(JSON.stringify(blocks)).toContain('1h 30m')
    expect(JSON.stringify(blocks)).toContain('resumed')
  })

  it('decodes a pi-goal event through the transcript decoder as one compact row', () => {
    const line = JSON.stringify(continuationRecord())
    const decoded = decodeOmpTranscriptLine(line, 'fallback')
    expect(decoded?.role).toBe('system')
    expect(decoded?.blocks).toHaveLength(1)
    expect(JSON.stringify(decoded)).not.toContain('Audit completion with real evidence')
  })

  it('ignores inherited status keys and falls back to the continuation label', () => {
    const record = continuationRecord()
    record.details = { kind: 'constructor', goal, timestamp: 1 }
    const blocks = displayedCustomMessageBlocks(record)
    expect(blocks).toHaveLength(1)
    expect(JSON.stringify(blocks)).toContain('continuing')
    expect(JSON.stringify(blocks)).not.toContain('native code')
  })
})
