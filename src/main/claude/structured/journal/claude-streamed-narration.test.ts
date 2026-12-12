import { expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

function setup() {
  const rows = new Map<string, AgentJournalItemBody>()
  const translator = createClaudeJournalTranslator({
    sink: {
      appendItem: (identity, body) => {
        if (body.kind !== 'turn') {
          rows.set(agentJournalItemKey(identity), body)
        }
      },
      appendTombstone: vi.fn(),
      publish: vi.fn()
    }
  })
  const frame = (message: Record<string, unknown>, observedAt?: number): void =>
    translator.handle({
      type: 'message',
      sessionId: 'orca-session',
      ...(observedAt === undefined ? {} : { observedAt }),
      message: {
        session_id: 'session',
        parent_tool_use_id: null,
        ...message
      }
    })
  const stream = (uuid: string, event: Record<string, unknown>, observedAt?: number): void =>
    frame({ type: 'stream_event', uuid, event }, observedAt)
  const final = (uuid: string, content: unknown[], observedAt?: number): void =>
    frame(
      {
        type: 'assistant',
        uuid,
        message: { id: 'message-1', role: 'assistant', content }
      },
      observedAt
    )
  return { rows, translator, frame, stream, final }
}

it('keeps a user-directed narration between tool calls as assistant prose', () => {
  const { rows, stream, final, translator } = setup()
  final('first-call', [{ type: 'tool_use', id: 'first', name: 'Bash', input: {} }])
  stream('start', { type: 'message_start', message: { id: 'message-1' } })
  stream('narration-text', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking: 'Run the setup script in your terminal.' }
  })
  translator.flush()
  final('narration', [
    { type: 'thinking', thinking: '', signature: 'CAQSFgoRCBIYAjgBQgluYXJyYXRpb24SAQA=' },
    { type: 'tool_use', id: 'second', name: 'Bash', input: {} }
  ])
  final('thought', [
    {
      type: 'thinking',
      thinking: 'Check the result.',
      signature: 'CAQSFQoQCBIYAjgBQgh0aGlua2luZxIBAA=='
    }
  ])
  expect(
    [...rows.values()].map((body) =>
      body.kind === 'message' ? [body.role, body.blocks] : body.kind
    )
  ).toEqual([
    'tool-call',
    [
      'assistant',
      [
        {
          type: 'text',
          text: 'Run the setup script in your terminal.',
          presentation: 'narration'
        }
      ]
    ],
    'tool-call',
    ['reasoning', [{ type: 'text', text: 'Check the result.' }]]
  ])
  translator.dispose()
})
