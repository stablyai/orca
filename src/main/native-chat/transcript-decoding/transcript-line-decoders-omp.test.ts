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

  const piGoalLine = (id: string, details: unknown, content = 'raw', display = true): string =>
    JSON.stringify({
      type: 'custom_message',
      id,
      customType: 'pi-goal-event',
      display,
      content,
      details
    })
  const decodePiGoal = (id: string, details: unknown, content = 'raw', display = true) =>
    decodeOmpChatTranscriptLine(piGoalLine(id, details, content, display), 'fallback')

  it('decodes pi-goal-event v3 and pre-v3 custom messages into compact chat rows while worker reads keep raw prompt', () => {
    const rawPrompt =
      'Continue working toward the active thread goal.\n\n<untrusted_objective>\nRefactor\n</untrusted_objective>'
    const v3Line = piGoalLine(
      'g1',
      {
        kind: 'continuation',
        goal: {
          objective: 'Refactor SSH\n  retry\u0007loop with <untrusted> tags',
          tokenBudget: 50_000,
          tokensUsed: 12_400,
          timeUsedSeconds: 185
        }
      },
      rawPrompt
    )
    const decoded = decodeOmpChatTranscriptLine(v3Line, 'fallback')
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
    expect(decodeOmpTranscriptLine(v3Line, 'fallback')?.blocks).toEqual([
      { type: 'text', text: rawPrompt }
    ])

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
          goal: { objective: 'Ship release', tokenBudget: null, timeUsedSeconds: 3_720 }
        }
      }
    })
    expect(decodeOmpChatTranscriptLine(preV3Line, 'fallback')?.blocks[0]).toMatchObject({
      type: 'text',
      presentation: PI_GOAL_EVENT_PRESENTATION,
      text: 'Goal (achieved): Ship release · 1h 2m'
    })
  })

  it('bounds long pi-goal objectives without splitting surrogate pairs and handles numeric edge cases', () => {
    const block = decodePiGoal('g-long', {
      kind: 'budget_limited',
      goal: { objective: '🚀'.repeat(1_500), tokenBudget: 999_950, tokensUsed: 999_950 }
    })?.blocks[0]
    expect(block?.type).toBe('text')
    if (block?.type === 'text') {
      expect(block.text).toContain('1M / 1M tokens')
      expect(block.text.includes('\uFFFD')).toBe(false)
      const frame = readPiGoalEventFrame(block.providerFrame)
      expect(frame?.objective?.endsWith('…')).toBe(true)
      expect(frame?.objective?.length).toBeLessThanOrEqual(2_000)
      expect(frame?.objective?.includes('\uFFFD')).toBe(false)
    }

    const frac = decodePiGoal('g-frac', {
      kind: 'active',
      goal: { objective: 'Check budget', tokenBudget: 0.2, tokensUsed: 3, timeUsedSeconds: 45 }
    })?.blocks[0]
    expect(frac).toMatchObject({
      type: 'text',
      presentation: PI_GOAL_EVENT_PRESENTATION,
      text: 'Goal (active): Check budget · 45s'
    })
    expect(frac?.type === 'text' ? readPiGoalEventFrame(frac.providerFrame) : null).toEqual({
      kind: 'active',
      objective: 'Check budget',
      usage: { timeUsedSeconds: 45 }
    })

    const boundary = decodePiGoal('g-boundary', {
      kind: 'continuation',
      goal: { objective: `\u0007   ${'a'.repeat(96)} ${'b'.repeat(100)}${' '.repeat(2_100)}` }
    })?.blocks[0]
    expect(boundary).toMatchObject({ type: 'text', text: `Goal (continuing): ${'a'.repeat(95)}…` })
    expect(boundary?.type === 'text' ? readPiGoalEventFrame(boundary.providerFrame) : null).toEqual(
      {
        kind: 'continuation',
        objective: `${'a'.repeat(96)} ${'b'.repeat(100)}`
      }
    )
  })

  it('falls back to raw content on malformed pi-goal-event details and hides display: false rows', () => {
    const raw = 'Continue working toward the active thread goal.'
    expect(decodePiGoal('g3', { kind: 'unknown-kind' }, raw)?.blocks).toEqual([
      { type: 'text', text: raw }
    ])
    expect(
      decodePiGoal('g3b', { kind: 'continuation', goal: { objective: 42 } }, raw)?.blocks
    ).toEqual([{ type: 'text', text: raw }])
    expect(decodePiGoal('g4', { kind: 'paused', goal: null }, raw, false)).toBeNull()
    const legacyAdvisor = JSON.stringify({
      type: 'message',
      id: 'legacy-advisor',
      message: { role: 'custom', customType: 'advisor', display: true, content: 'Legacy advisory' }
    })
    expect(decodeOmpTranscriptLine(legacyAdvisor, 'fallback')?.blocks).toEqual([
      { type: 'text', text: 'Legacy advisory' }
    ])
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

describe('decodeOmpChatTranscriptLine Pi codemode results', () => {
  it('strips the script header and merges nested call arguments from details and nestedCalls', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'cm-result',
      message: {
        role: 'toolResult',
        toolCallId: 'call_cm',
        toolName: 'codemode',
        content: [
          { type: 'text', text: 'Script completed\nWall time 0.1 seconds\nOutput:\n' },
          { type: 'text', text: '==> text 1/1 <==\nhello' }
        ],
        details: {
          calls: [
            {
              id: 'call_cm/1',
              name: 'read',
              args: '{"path":"/tmp/a"}',
              status: 'ok',
              durationMs: 7.6
            }
          ]
        },
        nestedCalls: {
          calls: [
            {
              id: 'call_cm/1',
              name: 'read',
              status: 'ok',
              arguments: { path: '/tmp/a' },
              durationMs: 8
            }
          ],
          complete: true
        },
        durationMs: 147,
        isError: false
      }
    })
    expect(decodeOmpChatTranscriptLine(line, 'fallback')?.blocks).toEqual([
      {
        type: 'tool-result',
        callId: 'call_cm',
        output: '==> text 1/1 <==\nhello',
        codemode: {
          calls: [
            {
              id: 'call_cm/1',
              name: 'read',
              args: { path: '/tmp/a' },
              status: 'ok',
              durationMs: 7.6
            }
          ],
          complete: true,
          durationMs: 147
        }
      }
    ])
  })

  it('keeps script error text and failure status while stripping the failed header', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'cm-failed',
      message: {
        role: 'toolResult',
        toolCallId: 'call_fail',
        toolName: 'codemode',
        content: [
          { type: 'text', text: 'Script failed\nWall time 0.0 seconds\nOutput:\n' },
          { type: 'text', text: 'Script error:\nError: boom' }
        ],
        details: {
          calls: [{ id: 'call_fail/1', name: 'write', status: 'error', error: 'EACCES' }]
        },
        isError: true
      }
    })
    const blocks = decodeOmpChatTranscriptLine(line, 'fallback')?.blocks ?? []
    expect(blocks).toMatchObject([
      {
        type: 'tool-result',
        callId: 'call_fail',
        output: 'Script error:\nError: boom',
        isError: true,
        codemode: {
          calls: [{ id: 'call_fail/1', name: 'write', status: 'error', error: 'EACCES' }]
        }
      }
    ])
  })

  it('leaves non-codemode Pi tool results untouched', () => {
    const line = JSON.stringify({
      type: 'message',
      id: 'other-result',
      message: {
        role: 'toolResult',
        toolCallId: 'call_other',
        toolName: 'bash',
        content: [{ type: 'text', text: 'Script completed\n' }]
      }
    })
    expect(decodeOmpChatTranscriptLine(line, 'fallback')?.blocks).toEqual([
      { type: 'tool-result', callId: 'call_other', output: 'Script completed\n' }
    ])
  })
})
