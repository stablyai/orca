import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

/** The red rows of one turn whose automatic compaction failed and that ended with `result`. */
function errorsAfterFailedCompaction(result: string): string[] {
  const bodies: AgentJournalItemBody[] = []
  const journal = createClaudeJournalTranslator({
    sink: {
      appendItem: (_identity, body) => bodies.push(body),
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  const send = (message: Record<string, unknown>, startsTurn?: true) =>
    journal.handle({
      type: 'message',
      sessionId: 'orca',
      observedAt: 1_000,
      message: { session_id: 'claude-session-1', parent_tool_use_id: null, ...message },
      ...(startsTurn ? { startsTurn } : {})
    })
  const text = (value: string) => [{ type: 'text', text: value }]
  send({ type: 'user', uuid: 'prompt', message: { role: 'user', content: text('hi') } }, true)
  // As Claude Code 2.1.354 reports it.
  send({
    type: 'system',
    subtype: 'status',
    uuid: 'status',
    status: null,
    compact_result: 'failed',
    compact_error: 'exhausted'
  })
  send({ type: 'result', subtype: 'success', uuid: 'result', is_error: true, num_turns: 1, result })
  return bodies.flatMap((body) =>
    body.kind === 'status' && body.tone === 'error' ? [body.text] : []
  )
}

it('says the context is full when compacting failed and the message was still too long', () => {
  expect(errorsAfterFailedCompaction('Prompt is too long')).toContain(
    'Context is full. Start a new thread.'
  )
  expect(errorsAfterFailedCompaction('API Error: 529 Overloaded')).toContain(
    'Compaction failed: exhausted.'
  )
})
