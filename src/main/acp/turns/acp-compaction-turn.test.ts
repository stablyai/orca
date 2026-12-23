import { expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'

it('keeps the provider refusal on end_turn unless that compaction was cancelled', () => {
  function finish(...cancelledIds: string[]) {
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
    for (const compactionId of cancelledIds) {
      report({ sessionUpdate: 'compaction_update', compactionId, status: 'cancelled' })
    }
    return lane.promptResult('c', { stopReason: 'end_turn' }, 3)
  }

  expect(finish('earlier')).toMatchObject([
    { body: { failure: { kind: 'usageLimitReached', usageLimit: { resetsAt: 30_002 } } } },
    { type: 'turn.end', outcome: 'failure' }
  ])
  expect(finish('current', 'earlier')).toMatchObject([
    { type: 'turn.end', outcome: 'cancellation' }
  ])
})
