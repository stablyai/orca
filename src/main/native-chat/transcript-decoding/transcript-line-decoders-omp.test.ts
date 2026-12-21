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
  decodeOmpTranscriptLine
} from './transcript-line-decoders-omp'

describe('decodeOmpTranscriptLine', () => {
  it('preserves Markdown indentation and hard breaks in imported message blocks', () => {
    const content = [{ type: 'text', text: '    example  \n' }]
    const line = JSON.stringify({ type: 'message', message: { role: 'user', content } })
    expect(decodeOmpChatTranscriptLine(line, 'example')?.blocks).toEqual(content)
  })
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
