import { expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { HERMES_ACP_DIALECT } from './hermes-dialect'

it('keeps parallel Hermes delegates distinct when only the first update names the task', () => {
  const translator = new AcpTimelineTranslator({ sessionId: 'parent', dialect: HERMES_ACP_DIALECT })
  translator.openPrompt('turn', 1)
  function report(sessionId: string, fields: object, at: number) {
    translator.notification(
      'session/update',
      {
        sessionId: 'parent',
        update: { sessionUpdate: 'subagent_update', sessionId, ...fields }
      },
      at
    )
  }

  report('a', { title: 'Trace request', state: { state: 'running' } }, 2)
  report('b', { title: 'Check retries', state: { state: 'running' } }, 3)
  report('b', { state: { state: 'idle', stopReason: 'end_turn' } }, 4)
  report('a', { state: { state: 'idle' }, _meta: { hermes: { status: 'failed' } } }, 5)

  expect(translator.subagents.drainEvidence()).toMatchObject([
    { type: 'live', child: { handle: { id: 'a' }, description: 'Trace request' } },
    { type: 'live', child: { handle: { id: 'b' }, description: 'Check retries' } },
    { type: 'ended', handle: { id: 'b' }, outcome: 'succeeded' },
    { type: 'ended', handle: { id: 'a' }, outcome: 'failed' }
  ])
})
