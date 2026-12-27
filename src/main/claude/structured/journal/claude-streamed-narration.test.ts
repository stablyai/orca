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

it('marks a streamed thought as narration on its own row once its signature arrives', () => {
  const { rows, stream, final, translator } = setup()
  const text = 'Run the setup script in your terminal.'
  stream('start', { type: 'message_start', message: { id: 'message-1' } })
  stream('narration-text', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking: text }
  })
  translator.flush()
  expect([...rows.values()]).toMatchObject([
    { role: 'reasoning', state: 'running', blocks: [{ type: 'text', text }] }
  ])
  final('narration', [
    { type: 'thinking', thinking: '', signature: 'CAQSFgoRCBIYAjgBQgluYXJyYXRpb24SAQA=' }
  ])
  final('thought', [
    {
      type: 'thinking',
      thinking: 'Check the result.',
      signature: 'CAQSFQoQCBIYAjgBQgh0aGlua2luZxIBAA=='
    }
  ])
  expect(
    [...rows.values()].map(
      (body) => body.kind === 'message' && [body.role, body.state, body.blocks]
    )
  ).toEqual([
    ['reasoning', 'completed', [{ type: 'text', text, presentation: 'narration' }]],
    ['reasoning', 'completed', [{ type: 'text', text: 'Check the result.' }]]
  ])
  translator.dispose()
})
