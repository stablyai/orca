import { expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError } from '../transport/acp-errors'

it('keeps a provisional refusal unless this compaction confirms recovery or cancellation', () => {
  function finish(status?: 'cancelled' | 'completed', error?: AcpAgentError) {
    const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: ANTIGRAVITY_ACP_DIALECT })
    lane.openPrompt('c', 1, 'compact:1')
    const report = (update: unknown) =>
      lane.notification('session/update', { sessionId: 's', update }, 2)
    report({ sessionUpdate: 'compaction_update', compactionId: 'current', status: 'in_progress' })
    report({
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'text',
        text: '\n⚠ RESOURCE_EXHAUSTED (code 429): You exceeded your current quota. Please retry in 30s.\n'
      }
    })
    if (status) {
      report({ sessionUpdate: 'compaction_update', compactionId: 'current', status })
    }
    report({ sessionUpdate: 'compaction_update', compactionId: 'earlier', status: 'cancelled' })
    return error
      ? lane.promptFailed('c', error, 3)
      : lane.promptResult('c', { stopReason: 'end_turn' }, 3)
  }

  expect(finish()).toMatchObject([
    { body: { failure: { kind: 'usageLimitReached', usageLimit: { resetsAt: 30_002 } } } },
    { type: 'turn.end', outcome: 'failure' }
  ])
  expect(finish('completed').at(-1)).toMatchObject({ type: 'turn.end', outcome: 'success' })
  const cancelled = [{ type: 'turn.end', outcome: 'cancellation' }]
  expect(finish('cancelled')).toMatchObject(cancelled)
  expect(finish('cancelled', new AcpAgentError(-32603, 'admitted_turn_failed'))).toMatchObject(
    cancelled
  )
})
