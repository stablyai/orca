import { describe, expect, it } from 'vitest'
import { isAgentSessionReplyBoundary } from '../../../shared/agent-session/journal/agent-session-reply-boundary'
import { foldToolMessages } from '../../../shared/native-chat/tools/native-chat-tool-fold'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '../../../shared/native-chat/transcript/folding/native-chat-turn-fold'
import { NATIVE_CHAT_ADVISOR_PRESENTATION } from '../../../shared/native-chat/transcript/notices/native-chat-notice'
import {
  PI_GOAL_EVENT_PRESENTATION,
  readPiGoalEventFrame
} from '../../../shared/native-chat/transcript/notices/pi-goal-event'
import {
  decodeOmpChatTranscriptLine,
  decodeOmpTranscriptLine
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

  it('decodes pi-goal-event v3 and pre-v3 custom messages into compact goal rows', () => {
    const rawPrompt =
      'Continue working toward the active thread goal.\n\n<untrusted_objective>\nRefactor SSH retry loop\n</untrusted_objective>'
    const v3Line = JSON.stringify({
      type: 'custom_message',
      id: 'g1',
      customType: 'pi-goal-event',
      display: true,
      content: rawPrompt,
      details: {
        kind: 'continuation',
        goal: {
          version: 1,
          id: 'goal-1',
          objective: 'Refactor SSH\n  retry loop\u0007 with <untrusted> tags',
          status: 'active',
          tokenBudget: 50_000,
          tokensUsed: 12_400,
          timeUsedSeconds: 185
        }
      }
    })
    const decoded = decodeOmpTranscriptLine(v3Line, 'fallback')
    expect(decoded?.role).toBe('system')
    expect(decoded?.blocks).toHaveLength(1)
    const [block] = decoded!.blocks
    expect(block).toMatchObject({
      type: 'text',
      presentation: PI_GOAL_EVENT_PRESENTATION,
      text: 'Goal (continuing): Refactor SSH retry loop with <untrusted> tags · 12.4K / 50K tokens'
    })
    expect(block!.type === 'text' ? readPiGoalEventFrame(block!.providerFrame) : null).toEqual({
      kind: 'continuation',
      objective: 'Refactor SSH\n  retry loop with <untrusted> tags',
      usage: { tokensUsed: 12_400, tokenBudget: 50_000 }
    })

    // Pre-v3 role: 'custom' rows share the same decoder.
    const preV3Line = JSON.stringify({
      type: 'message',
      id: 'g2',
      message: {
        role: 'custom',
        customType: 'pi-goal-event',
        display: true,
        content: rawPrompt,
        details: {
          kind: 'complete',
          goal: {
            objective: 'Ship release',
            tokenBudget: null,
            tokensUsed: 0,
            timeUsedSeconds: 3_720
          }
        }
      }
    })
    expect(decodeOmpTranscriptLine(preV3Line, 'fallback')?.blocks[0]).toMatchObject({
      type: 'text',
      presentation: PI_GOAL_EVENT_PRESENTATION,
      text: 'Goal (achieved): Ship release · 1h 2m'
    })
  })

  it('bounds long pi-goal objectives without splitting surrogate pairs and handles numeric edge cases', () => {
    const emojiObjective = '🚀'.repeat(1_500)
    const line = JSON.stringify({
      type: 'custom_message',
      id: 'g-long',
      customType: 'pi-goal-event',
      display: true,
      content: 'raw',
      details: {
        kind: 'budget_limited',
        goal: {
          objective: emojiObjective,
          tokenBudget: 999_950,
          tokensUsed: 999_950,
          timeUsedSeconds: 45
        }
      }
    })
    const block = decodeOmpTranscriptLine(line, 'fallback')?.blocks[0]
    expect(block?.type).toBe('text')
    if (block?.type === 'text') {
      expect(block.text).toContain('1M / 1M tokens')
      expect(block.text.includes('\uFFFD')).toBe(false)
      const frame = readPiGoalEventFrame(block.providerFrame)
      expect(frame?.objective?.endsWith('…')).toBe(true)
      expect(frame?.objective?.length).toBeLessThanOrEqual(2_000)
      expect(frame?.objective?.includes('\uFFFD')).toBe(false)
    }

    // Sub-0.5 fractional tokenBudget rounds to 0 and falls back to elapsed seconds consistently.
    const fractionalBudgetLine = JSON.stringify({
      type: 'custom_message',
      id: 'g-frac',
      customType: 'pi-goal-event',
      display: true,
      content: 'raw',
      details: {
        kind: 'active',
        goal: {
          objective: 'Check budget',
          tokenBudget: 0.2,
          tokensUsed: 3,
          timeUsedSeconds: 45
        }
      }
    })
    const fractionalBlock = decodeOmpTranscriptLine(fractionalBudgetLine, 'fallback')?.blocks[0]
    expect(fractionalBlock).toMatchObject({
      type: 'text',
      presentation: PI_GOAL_EVENT_PRESENTATION,
      text: 'Goal (active): Check budget · 45s'
    })
    expect(
      fractionalBlock?.type === 'text' ? readPiGoalEventFrame(fractionalBlock.providerFrame) : null
    ).toEqual({
      kind: 'active',
      objective: 'Check budget',
      usage: { timeUsedSeconds: 45 }
    })

    // Control-stripped leading spaces trim cleanly, trailing whitespace does not add an ellipsis,
    // and a summary cut on a space right at the 96-unit boundary still keeps its ellipsis.
    const boundaryLine = JSON.stringify({
      type: 'custom_message',
      id: 'g-boundary',
      customType: 'pi-goal-event',
      display: true,
      content: 'raw',
      details: {
        kind: 'continuation',
        goal: {
          objective: `\u0007   ${'a'.repeat(96)} ${'b'.repeat(100)}${' '.repeat(2_100)}`
        }
      }
    })
    const boundaryBlock = decodeOmpTranscriptLine(boundaryLine, 'fallback')?.blocks[0]
    expect(boundaryBlock).toMatchObject({
      type: 'text',
      text: `Goal (continuing): ${'a'.repeat(95)}…`
    })
    expect(
      boundaryBlock?.type === 'text' ? readPiGoalEventFrame(boundaryBlock.providerFrame) : null
    ).toEqual({
      kind: 'continuation',
      objective: `${'a'.repeat(96)} ${'b'.repeat(100)}`
    })
  })

  it('falls back to raw content on malformed pi-goal-event details and hides display: false rows', () => {
    const rawPrompt = 'Continue working toward the active thread goal.'
    const malformedLine = JSON.stringify({
      type: 'custom_message',
      id: 'g3',
      customType: 'pi-goal-event',
      display: true,
      content: rawPrompt,
      details: { kind: 'unknown-kind' }
    })
    expect(decodeOmpTranscriptLine(malformedLine, 'fallback')?.blocks).toEqual([
      { type: 'text', text: rawPrompt }
    ])

    const nonStringObjectiveLine = JSON.stringify({
      type: 'custom_message',
      id: 'g3b',
      customType: 'pi-goal-event',
      display: true,
      content: rawPrompt,
      details: { kind: 'continuation', goal: { objective: 42 } }
    })
    expect(decodeOmpTranscriptLine(nonStringObjectiveLine, 'fallback')?.blocks).toEqual([
      { type: 'text', text: rawPrompt }
    ])

    const hiddenLine = JSON.stringify({
      type: 'custom_message',
      id: 'g4',
      customType: 'pi-goal-event',
      display: false,
      content: rawPrompt,
      details: { kind: 'paused', goal: null }
    })
    expect(decodeOmpTranscriptLine(hiddenLine, 'fallback')).toBeNull()
  })

  it('keeps the first indent of saved OMP text and thinking blocks while dropping edge blank lines', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'm-indent',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '\n\n  plan step\n' },
          { type: 'text', text: '    indented()\n\n' }
        ]
      }
    })
    expect(decodeOmpTranscriptLine(line, 'fallback')?.blocks).toEqual([
      { type: 'text', text: '  plan step' },
      { type: 'text', text: '    indented()' }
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
