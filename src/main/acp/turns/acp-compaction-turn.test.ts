import { expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError } from '../transport/acp-errors'

it('settles only the provisional refusals covered by a compaction recovery or cancellation', () => {
  const current = { sessionUpdate: 'compaction_update', compactionId: 'current' }
  const start = { ...current, status: 'in_progress' }
  const completed = { ...current, status: 'completed' }
  const cancelled = { ...current, status: 'cancelled' }
  const stale = { ...cancelled, compactionId: 'earlier' }
  const warning = {
    sessionUpdate: 'agent_message_chunk',
    messageId: 'step-5',
    content: {
      type: 'text',
      text: '\n⚠ RESOURCE_EXHAUSTED (code 429): You exceeded your current quota. Please retry in 30s.\n'
    }
  }
  function finish(updates: unknown[], error?: AcpAgentError) {
    const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: ANTIGRAVITY_ACP_DIALECT })
    lane.openPrompt('c', 1, 'compact:1')
    for (const update of updates) {
      lane.notification('session/update', { sessionId: 's', update }, 2)
    }
    return error
      ? lane.promptFailed('c', error, 3)
      : lane.promptResult('c', { stopReason: 'end_turn' }, 3)
  }

  const refusal = [
    { body: { failure: { kind: 'usageLimitReached', usageLimit: { resetsAt: 30_002 } } } },
    { type: 'turn.end', outcome: 'failure' }
  ]
  const success = { type: 'turn.end', outcome: 'success' }
  expect(finish([start, warning, warning, stale])).toMatchObject(refusal)
  expect(finish([warning, completed]).at(-1)).toMatchObject(success)
  const unconfirmed = { body: { failure: { kind: 'compactionUnconfirmed' } } }
  const prose = {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Retry later.' }
  }
  expect(finish([start, completed, warning, prose])[0]).toMatchObject(unconfirmed)
  expect(finish([warning, completed, { ...start, compactionId: 'new' }])).toMatchObject(refusal)
  expect(finish([start, warning, completed, warning]).at(-1)).toMatchObject(success)
  const next = { ...warning, messageId: 'step-6' }
  const replay = { ...prose, messageId: warning.messageId }
  expect(finish([replay, next, replay])).toMatchObject(refusal)
  expect(
    finish([start, warning, prose, completed, next, replay, warning, completed])
  ).toMatchObject(refusal)

  const stopped = [start, warning, cancelled, stale]
  const cancellation = [{ type: 'turn.end', outcome: 'cancellation' }]
  expect(finish([cancelled, start])).toMatchObject(cancellation)
  expect(finish(stopped)).toMatchObject(cancellation)
  expect(finish(stopped, new AcpAgentError(-32603, 'admitted_turn_failed'))).toMatchObject(
    cancellation
  )
})
