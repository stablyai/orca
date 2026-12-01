import { expect, it } from 'vitest'
import { openStopJournal } from '../../../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'
import { claudeProvisionalCorrectionWriter } from '../../subagents/claude-provisional-row-corrections'

it('persists one final charge per Claude response across multiple text blocks and tool-only finals', () => {
  const journal = openStopJournal({ deferred: true })
  const translator = createClaudeJournalTranslator({ sink: journal.sink })
  const send = (uuid: string, id: string, content: unknown[], output: number) => {
    translator.handle({
      type: 'message',
      sessionId: 'chat-1',
      observedAt: 1_800_000_000_000,
      message: {
        type: 'assistant',
        session_id: 'claude-session',
        parent_tool_use_id: null,
        uuid,
        message: {
          id,
          role: 'assistant',
          content,
          usage: { input_tokens: 100, cache_read_input_tokens: 200, output_tokens: output }
        }
      }
    })
  }
  try {
    send('first-block', 'response-a', [{ type: 'text', text: 'First text block' }], 10)
    send('second-block', 'response-a', [{ type: 'text', text: 'Second text block' }], 20)
    send(
      'tool-block',
      'response-a',
      [{ type: 'tool_use', id: 'tool-a', name: 'Read', input: {} }],
      30
    )
    send('next-response', 'response-b', [{ type: 'text', text: 'A separate request' }], 40)
    journal.drain()
    claudeProvisionalCorrectionWriter(journal.sink)(
      { provider: 'claude', sessionId: 'claude-session', uuid: 'first-block' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'First text block' }] },
      { agentId: 'resolved-child', turnScope: { kind: 'thread' } }
    )
    journal.drain()
    const replies = journal.items().flatMap(({ body }) => (body.kind === 'message' ? [body] : []))
    expect(replies.map((reply) => reply.usage)).toEqual([
      {
        inputTokens: 100,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 200,
        outputTokens: 30
      },
      undefined,
      { inputTokens: 100, cacheCreationInputTokens: 0, cacheReadInputTokens: 200, outputTokens: 40 }
    ])
  } finally {
    translator.dispose()
    journal.close()
  }
})
