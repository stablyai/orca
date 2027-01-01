import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

function failuresAfterCompaction(
  compactError: string | null,
  result: string,
  fields?: { terminal_reason?: string; api_error_status?: number },
  syntheticReply?: true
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
  if (compactError !== null) {
    send({
      type: 'system',
      subtype: 'status',
      uuid: 'status',
      status: null,
      compact_result: 'failed',
      compact_error: compactError
    })
  }
  if (syntheticReply) {
    // Claude Code also writes the error as a synthetic assistant message before its result.
    send({
      type: 'assistant',
      uuid: 'reply',
      is_api_error_message: true,
      api_error_status: 500,
      message: { role: 'assistant', model: '<synthetic>', content: text(result) }
    })
  }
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

it('keeps the compacting line until its boundary, and never past a failure or the next work', () => {
  const line = 'Compacting the conversation'
  const linesAfter = (...messages: Record<string, unknown>[]): (string | null)[] => {
    const lines: (string | null)[] = []
    const journal = createClaudeJournalTranslator({
      sink: {
        appendItem: () => {},
        appendTombstone: () => {},
        publish: () => {},
        setActivity: (activity) => lines.push(activity?.text ?? null)
      }
    })
    const prompt = { type: 'user', uuid: 'prompt', message: { role: 'user', content: 'hi' } }
    const compacting = { type: 'system', subtype: 'status', status: 'compacting' }
    for (const message of [prompt, compacting, ...messages]) {
      journal.handle({
        type: 'message',
        sessionId: 'orca',
        observedAt: 1_000,
        message: { session_id: 'claude-session-1', parent_tool_use_id: null, ...message },
        ...(message === prompt ? { startsTurn: true as const } : {})
      })
    }
    const after = lines.slice(lines.indexOf(line))
    journal.dispose()
    return after
  }
  const ended = (compact_result: string) => ({
    type: 'system',
    subtype: 'status',
    status: null,
    compact_result
  })
  const boundary = { type: 'system', subtype: 'compact_boundary', uuid: 'boundary' }
  const reply = {
    type: 'stream_event',
    uuid: 'reply',
    event: { type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [] } }
  }
  expect(linesAfter(ended('success'))).toEqual([line])
  expect(linesAfter(ended('success'), boundary)).toEqual([line, null])
  expect(linesAfter(ended('success'), reply)).toEqual([line, null])
  expect(linesAfter(ended('failed'))).toEqual([line, null])
})

// A gateway wraps the provider's refusal in a 500 and Claude never compacts, so no compaction is held.
const gatewayRefusal =
  'Error calling acompletion for non-Anthropic model: BadRequestError: OpenAIException - input token limit is 1048576'

it('identifies full context for a gateway input-token refusal without a held compaction', () => {
  expect(
    failuresAfterCompaction(null, `API Error: 500 ${gatewayRefusal}`, { api_error_status: 500 })
  ).toEqual(['contextFull'])
  expect(failuresAfterCompaction(null, gatewayRefusal)).toEqual(['contextFull'])
  expect(
    failuresAfterCompaction(null, `${gatewayRefusal} · Server-side issue`, {
      api_error_status: 500
    })
  ).toEqual(['contextFull'])
  expect(
    failuresAfterCompaction(
      null,
      `API Error: 500 ${gatewayRefusal}. This is a server-side issue, usually temporary`,
      {
        api_error_status: 500
      }
    )
  ).toEqual(['contextFull'])
  expect(
    failuresAfterCompaction(null, `API Error: 500 ${gatewayRefusal}\nSee the gateway log`, {
      api_error_status: 500
    })
  ).toEqual(['contextFull'])
  expect(
    failuresAfterCompaction(
      null,
      `API Error: 500 ${gatewayRefusal}`,
      { api_error_status: 500 },
      true
    )
  ).toEqual(['contextFull'])
  expect(
    failuresAfterCompaction(
      null,
      `500 Error calling acompletion for non-Anthropic model: BadRequestError: OpenAIException - Input exceeds the context limit (1048568 tokens). Please shorten the input.`,
      { api_error_status: 500 }
    )
  ).toEqual(['contextFull'])
})

it('leaves other 500s, overloads, rate limits and per-time-unit token limits as they read today', () => {
  const texts = [
    'API Error: 500 Internal server error',
    'API Error: 529 Overloaded',
    'API Error: 429 input token limit is 1048576 per minute',
    'API Error: 500 input token limit is 30,000 per minute',
    'API Error: 500 input token limit is 30000 (TPM)',
    'API Error: 500 input token limit is 1.5M TPM',
    'API Error: 500 rate limit: input tokens per minute exceeded'
  ]
  for (const text of texts) {
    expect(
      failuresAfterCompaction(null, text, { api_error_status: Number(/\d{3}/.exec(text)?.[0]) })
    ).toEqual([text])
  }
  // The number ends at character 512, the limit for shown details.
  const longText = `${' input token limit is 30000'.padStart(512, 'x')} per minute`
  expect(failuresAfterCompaction(null, longText, { api_error_status: 500 })).not.toContain(
    'contextFull'
  )
  // A turn the user stopped is no failure, so it never reads as a full chat.
  expect(
    failuresAfterCompaction(null, `API Error: 500 ${gatewayRefusal}`, {
      api_error_status: 500,
      terminal_reason: 'aborted_streaming'
    })
  ).not.toContain('contextFull')
})
