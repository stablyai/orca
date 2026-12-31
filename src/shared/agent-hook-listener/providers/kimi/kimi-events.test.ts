import { describe, expect, it } from 'vitest'

import { createHookListenerState } from '../../listener-state'
import { normalizeKimiEvent } from './kimi-events'

describe('normalizeKimiEvent turn ends', () => {
  it.each([
    ['Stop', { agent_id: 'agent-0' }],
    ['StopFailure', { agent_id: 'agent-0', error_type: 'APIError' }],
    ['Interrupt', { agent_id: 'agent-0', reason: 'cancelled' }],
    ['Stop', { transcript_path: '/home/dev/.kimi/s1/agents/agent-0/wire.jsonl' }],
    ['Stop', { transcript_path: 'C:\\Users\\dev\\.kimi\\s1\\agents\\agent-0\\wire.jsonl' }]
  ])('ignores a subagent %s carrying %o', (eventName, hookPayload) => {
    expect(
      normalizeKimiEvent(createHookListenerState(), eventName, '', 'pane-1', hookPayload)
    ).toBeNull()
  })

  it.each([
    ['Stop', { transcript_path: '/home/dev/.kimi/s1/agents/main/wire.jsonl' }, {}],
    ['StopFailure', { error_type: 'APIError' }, { mainAgent: { outcome: 'failure' } }],
    ['Interrupt', { reason: 'cancelled' }, { interrupted: true }]
  ])('ends the pane turn on the lead %s', (eventName, hookPayload, verdict) => {
    expect(
      normalizeKimiEvent(createHookListenerState(), eventName, '', 'pane-1', {
        agent_id: 'main',
        ...hookPayload
      })
    ).toMatchObject({ state: 'done', ...verdict })
  })
})
