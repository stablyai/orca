import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  CLAUDE_UNCHECKED_REPLY as REPLY,
  CLAUDE_UNCHECKED_RESULT as UNCHECKED_RESULT,
  CLAUDE_UNCHECKED_SENTENCE as UNCHECKED_SENTENCE
} from '../../../../shared/native-chat/transcript/notices/claude-unchecked-actions-result.test-fixture'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

function runTurn(result: Record<string, unknown>) {
  const bodies: AgentJournalItemBody[] = []
  const journal = createClaudeJournalTranslator({
    sink: {
      appendItem: (_identity, body) => bodies.push(body),
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  const frame = (observedAt: number, message: Record<string, unknown>, startsTurn?: true) =>
    journal.handle({
      type: 'message',
      sessionId: 'orca',
      observedAt,
      message: { session_id: 'claude-session', parent_tool_use_id: null, ...message },
      ...(startsTurn ? { startsTurn } : {})
    })
  frame(1_000, { type: 'system', subtype: 'init', uuid: 'init-1' })
  const prompt = { role: 'user', content: [{ type: 'text', text: 'ship it' }] }
  frame(1_000, { type: 'user', uuid: 'prompt-1', message: prompt }, true)
  frame(1_100, {
    type: 'assistant',
    uuid: 'reply-1',
    message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: REPLY }] }
  })
  frame(1_200, { type: 'result', uuid: 'result-1', num_turns: 3, ...result })
  return {
    errorRows: bodies.flatMap((body) =>
      body.kind === 'status' && body.tone === 'error'
        ? [{ text: body.text, failure: body.failure?.kind }]
        : []
    ),
    outcome: bodies.map(readAgentJournalTurn).findLast(Boolean)?.outcome
  }
}

it('reports unchecked actions on a finished reply instead of repeating the reply', () => {
  const { errorRows, outcome } = runTurn(UNCHECKED_RESULT)
  expect(errorRows).toEqual([
    {
      text: UNCHECKED_SENTENCE,
      failure: 'permissionCheckUnavailable'
    }
  ])
  expect(outcome).toBe('failure')
})

it('still shows an API error that ends the turn as its own text', () => {
  const { errorRows, outcome } = runTurn({
    ...UNCHECKED_RESULT,
    terminal_reason: 'api_error',
    stop_reason: 'stop_sequence',
    api_error_status: 529,
    result: 'API Error: 529 Overloaded',
    errors: undefined
  })
  expect(errorRows).toEqual([{ text: 'API Error: 529 Overloaded', failure: undefined }])
  expect(outcome).toBe('failure')
})
