import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

/** The red rows of one turn whose automatic compaction failed and that ended with `result`. */
function errorsAfterFailedCompaction(
  compactError: string,
  result: string,
  resultFields?: Record<string, unknown>
): string[] {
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
    compact_error: compactError
  })
  send({
    type: 'result',
    subtype: 'success',
    uuid: 'result',
    is_error: true,
    num_turns: 1,
    result,
    ...resultFields
  })
  return bodies.flatMap((body) =>
    body.kind === 'status' && body.tone === 'error' ? [body.text] : []
  )
}

it('says the context is full, as the last error, only when Claude could not compact', () => {
  const full =
    'Context is full, and compacting could not free enough space. Start a new chat, or shorten large instruction files such as CLAUDE.md.'
  // One row: a folded turn shows only its last error.
  expect(errorsAfterFailedCompaction('exhausted', 'Prompt is too long')).toEqual([full])
  // One oversized message in a fresh chat: there was nothing to compact.
  expect(errorsAfterFailedCompaction('too_few_groups', 'Prompt is too long')).toEqual([
    'Compaction failed: there are too few earlier messages to compact.',
    'Prompt is too long'
  ])
  expect(errorsAfterFailedCompaction('exhausted', 'API Error: 529 Overloaded')).toEqual([
    'Compaction failed: it could not free enough space.',
    'API Error: 529 Overloaded'
  ])
  // As Claude Code 2.1.358 formats failed automatic compaction results.
  expect(
    errorsAfterFailedCompaction(
      'exhausted',
      'Prompt is too long · automatic compaction failed: exhausted'
    )
  ).toEqual([full])
  expect(
    errorsAfterFailedCompaction('exhausted', 'Context limit reached', {
      terminal_reason: 'prompt_too_long',
      api_error_status: 400,
      api_error_type: 'invalid_request_error'
    })
  ).toEqual([full])
  expect(
    errorsAfterFailedCompaction('exhausted', 'API Error: 529 Overloaded', {
      terminal_reason: 'api_error',
      api_error_status: 529,
      api_error_type: 'overloaded_error'
    })
  ).toEqual(['Compaction failed: it could not free enough space.', 'API Error: 529 Overloaded'])
  const apiError =
    'API Error: 400 Input tokens (1006563) plus max_tokens (64000) total 1070563, which exceeds the model context limit 1048576'
  const combined = `Prompt is too long · automatic compaction failed: ${apiError}`
  expect(
    errorsAfterFailedCompaction(apiError, combined, {
      terminal_reason: 'prompt_too_long',
      api_error_status: 400,
      api_error_type: 'invalid_request_error'
    })
  ).toEqual([combined])
  expect(
    errorsAfterFailedCompaction(
      'too_few_groups',
      'Prompt is too long · automatic compaction failed: too_few_groups'
    )
  ).toEqual([
    'Compaction failed: there are too few earlier messages to compact.',
    'Prompt is too long · automatic compaction failed: too_few_groups'
  ])
  expect(errorsAfterFailedCompaction(apiError, apiError)).toEqual([
    `Compaction failed: ${apiError}.`,
    apiError
  ])
})
