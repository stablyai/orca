import { expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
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
  expect(finish([start, warning, completed, warning]).at(-1)).toMatchObject(success)
  const next = { ...warning, messageId: 'step-6' }
  const replay = { ...prose, messageId: warning.messageId }
  const newStart = { ...start, compactionId: 'new' }
  expect(finish([newStart, completed, start, prose]).at(-1)).toMatchObject(success)
  expect(finish([newStart, warning, completed, start]).at(-1)).toMatchObject(success)
  expect(finish([newStart, completed, warning, start])).toMatchObject(refusal)
  expect(
    finish([start, warning, completed, newStart], new AcpAgentError(-32603, 'admitted_turn_failed'))
  ).toMatchObject(refusal)
  const thought = { ...replay, sessionUpdate: 'agent_thought_chunk' }
  expect(finish([start, thought, completed, replay, newStart])[0]).toMatchObject(unconfirmed)
  const later = {
    ...next,
    content: { type: 'text', text: warning.content.text.replace('30s', '60s') }
  }
  expect(finish([warning, later, completed, start, newStart])[0]).toMatchObject({
    body: {
      failure: {
        kind: 'usageLimitReached',
        usageLimit: { resetsAt: 60_002 },
        detail: {
          text: 'RESOURCE_EXHAUSTED (code 429): You exceeded your current quota. Please retry in 60s.'
        }
      }
    }
  })
  expect(finish([replay, next, replay])).toMatchObject(refusal)
  expect(
    finish([start, warning, prose, completed, next, replay, warning, completed])
  ).toMatchObject(refusal)

  const denied = {
    ...next,
    content: {
      type: 'text',
      text: "\n⚠ agent executor error: Error 403, Message: Permission 'aiplatform.endpoints.predict' denied, Status: PERMISSION_DENIED\n"
    }
  }
  expect(finish([warning, denied])[0]).toMatchObject({
    body: { providerFrame: { kind: 'antigravity-prediction-permission-denied' } }
  })

  const stopped = [start, warning, cancelled, stale]
  const cancellation = [{ type: 'turn.end', outcome: 'cancellation' }]
  expect(finish([cancelled, start])).toMatchObject(cancellation)
  expect(finish(stopped)).toMatchObject(cancellation)
  expect(finish(stopped, new AcpAgentError(-32603, 'admitted_turn_failed'))).toMatchObject(
    cancellation
  )
})

it('uses the provider diagnostic confirmed by an OMP status-only 429', () => {
  const quota = '429 ChatGPT: usage limit reached retry-after-ms=30000'
  const billing =
    '429 OpenAI: insufficient_quota, please add or update your payment method to continue'
  function reject(parts: string[], ids?: string[]) {
    const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: OMP_ACP_DIALECT })
    lane.openPrompt('c', 1, 'compact:1')
    for (const [index, text] of parts.entries()) {
      const update = {
        sessionUpdate: 'agent_message_chunk',
        messageId: ids ? ids[index] : `m${index}`,
        content: { type: 'text', text }
      }
      lane.notification('session/update', { sessionId: 's', update }, 2)
    }
    const error = new AcpAgentError(-32603, 'Provider request failed', { httpStatus: 429 })
    return lane.promptFailed('c', error, 3)[0]
  }
  const limit = {
    body: { failure: { kind: 'usageLimitReached', usageLimit: { resetsAt: 30_002 } } }
  }
  expect(reject(['Summarizing', quota])).toMatchObject(limit)
  expect(reject(['Summarizing', quota], [])).toMatchObject(limit)
  expect(reject(['Summarizing', quota, '…'], ['m0', 'm1', 'm0'])).toMatchObject(limit)
  expect(reject(['For example, “', quota, '” is one error.'])).toMatchObject({
    body: { failure: { kind: 'compactionFailed' } }
  })
  expect(reject([quota, billing])).toMatchObject({
    body: { failure: { kind: 'compactionFailed', detail: { text: billing } } }
  })
})
