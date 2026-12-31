import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

function failuresAfterCompaction(
  compactError: string,
  result: string,
  fields?: { terminal_reason?: string; api_error_status?: number }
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
    ...fields
  })
  journal.dispose()
  return bodies.flatMap((body) =>
    body.kind === 'status' && (body.tone === 'error' || body.tone === 'warning')
      ? [body.failure?.kind ?? body.text]
      : []
  )
}

it('identifies full context only when Claude exhausted compaction and rejected the prompt', () => {
  expect(failuresAfterCompaction('exhausted', 'Prompt is too long')).toEqual(['contextFull'])
  expect(
    failuresAfterCompaction(
      'exhausted',
      'Prompt is too long · automatic compaction failed: exhausted'
    )
  ).toEqual(['contextFull'])
  expect(
    failuresAfterCompaction('exhausted', 'Request failed', { terminal_reason: 'prompt_too_long' })
  ).toEqual(['contextFull'])
  expect(failuresAfterCompaction('too_few_groups', 'Prompt is too long')).toEqual([
    'compactionFailed',
    'Prompt is too long'
  ])
  expect(failuresAfterCompaction('exhausted', 'API Error: 529 Overloaded')).toEqual([
    'compactionFailed',
    'API Error: 529 Overloaded'
  ])
})

it('folds a compaction error only into a result that still shows it', () => {
  const detail = 'API Error: 400 Input tokens plus max_tokens exceed the context limit.'
  const result = `Prompt is too long · automatic compaction failed: ${detail}`
  expect(failuresAfterCompaction(detail, result)).toEqual([result])
  const limit = 'All available accounts have exhausted a shared session or weekly usage limit.'
  expect(
    failuresAfterCompaction(limit, `Automatic compaction failed: ${limit}`, {
      api_error_status: 429
    })
  ).toEqual(['compactionFailed', 'usageLimitReached'])
})
