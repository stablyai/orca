import { describe, expect, it } from 'vitest'
import { claudeContentBlocks } from './transcript-record-blocks'
import { claudeToolResults } from '../../claude/structured/journal/claude-structured-item-translation'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { foldToolMessages } from '../../../shared/native-chat/tools/native-chat-tool-fold'
import {
  nativeChatTurnAnswerRows,
  nativeChatTurnFoldRow
} from '../../../shared/native-chat/transcript/folding/native-chat-turn-fold'

describe('claudeContentBlocks', () => {
  it('keeps text indentation and tool output edges, dropping text edge blank lines', () => {
    expect(
      claudeContentBlocks([
        { type: 'text', text: '\n \n    indented()\n' },
        { type: 'thinking', thinking: '\tplan\n\n' },
        { type: 'text', text: ' \n\t ' },
        {
          type: 'tool_result',
          tool_use_id: 'read',
          content: [
            { type: 'text', text: '  1\tx\n' },
            { type: 'text', text: '  2\ty' }
          ]
        }
      ])
    ).toEqual([
      { type: 'text', text: '    indented()' },
      { type: 'text', text: '\tplan' },
      { type: 'tool-result', callId: 'read', output: '  1\tx\n  2\ty' }
    ])
  })

  it('keeps the tool names a ToolSearch result returns', () => {
    // Why: `tool_reference` blocks carry the name in `tool_name`, so the result came out empty.
    const content = [
      { type: 'tool_reference', tool_name: 'mcp__github__list_pull_requests' },
      { type: 'tool_reference', tool_name: 'mcp__github__search_pull_requests' }
    ]
    expect(claudeContentBlocks([{ type: 'tool_result', tool_use_id: 'ts', content }])).toEqual([
      {
        type: 'tool-result',
        callId: 'ts',
        output: 'mcp__github__list_pull_requests\nmcp__github__search_pull_requests'
      }
    ])
    expect(
      claudeToolResults({
        sessionId: 's',
        uuid: 'r',
        role: 'user',
        messageId: null,
        parentToolUseId: null,
        content: [{ type: 'tool_result', tool_use_id: 'ts', content }]
      })
    ).toMatchObject([
      {
        toolUseId: 'ts',
        output: 'mcp__github__list_pull_requests\nmcp__github__search_pull_requests'
      }
    ])
  })
})

it('uses a decoded successful TaskStop result to keep the preceding bot report visible', () => {
  const report: NativeChatMessage = {
    id: 'report',
    role: 'assistant',
    source: 'transcript',
    timestamp: 1,
    blocks: claudeContentBlocks([
      { type: 'text', text: 'Done.' },
      { type: 'tool_use', name: 'TaskStop', id: 'stop', input: { task_id: 'a' } }
    ])
  }
  const marker: NativeChatMessage = {
    ...report,
    id: 'marker',
    timestamp: 3,
    blocks: [{ type: 'text', text: 'NO_REPLY' }]
  }
  const answerIds = (callId: string, isError: boolean) => {
    const result: NativeChatMessage = {
      id: 'result',
      role: 'user',
      source: 'transcript',
      timestamp: 2,
      blocks: claudeContentBlocks([
        { type: 'tool_result', tool_use_id: callId, is_error: isError, content: 'Task stopped.' }
      ])
    }
    const rows = foldToolMessages([report, result, marker])
    return [
      ...nativeChatTurnAnswerRows(
        rows.map((row) => nativeChatTurnFoldRow(row, 'turn', undefined, true))
      )
    ].map((index) => rows[index]?.id)
  }
  expect(answerIds('stop', false)).toContain('report')
  expect(answerIds('stop', true)).not.toContain('report')
  expect(answerIds('other', false)).not.toContain('report')
})
