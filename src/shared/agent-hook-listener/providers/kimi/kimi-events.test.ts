import { describe, expect, it } from 'vitest'

import { createHookListenerState } from '../../listener-state'
import { normalizeKimiEvent } from './kimi-events'

const LEAD_TRANSCRIPT = '/home/dev/.kimi/sessions/s1/agents/main/context.jsonl'
const SUBAGENT_TRANSCRIPT = '/home/dev/.kimi/sessions/s1/agents/worker-1/context.jsonl'
const SUBAGENT_WIN_TRANSCRIPT = 'C:\\Users\\dev\\.kimi\\s1\\agents\\worker-1\\context.jsonl'

describe('normalizeKimiEvent subagent turn-end filtering', () => {
  it.each(['Stop', 'StopFailure', 'Interrupt'] as const)(
    'ignores subagent %s so the lead pane stays working',
    (eventName) => {
      const state = createHookListenerState()
      expect(
        normalizeKimiEvent(state, eventName, '', 'pane-1', {
          transcript_path: SUBAGENT_TRANSCRIPT
        })
      ).toBeNull()
    }
  )

  it('ignores subagent StopFailure on Windows transcript paths', () => {
    const state = createHookListenerState()
    expect(
      normalizeKimiEvent(state, 'StopFailure', '', 'pane-1', {
        transcript_path: SUBAGENT_WIN_TRANSCRIPT
      })
    ).toBeNull()
  })

  it('marks the lead pane done with failure on lead StopFailure', () => {
    const state = createHookListenerState()
    const payload = normalizeKimiEvent(state, 'StopFailure', '', 'pane-1', {
      transcript_path: LEAD_TRANSCRIPT
    })
    expect(payload?.state).toBe('done')
    expect(payload?.agentType).toBe('kimi')
    expect(payload?.mainAgent?.state).toBe('done')
    expect(payload?.mainAgent?.outcome).toBe('failure')
  })

  it('marks the lead pane done and interrupted on lead Interrupt', () => {
    const state = createHookListenerState()
    const payload = normalizeKimiEvent(state, 'Interrupt', '', 'pane-1', {
      transcript_path: LEAD_TRANSCRIPT
    })
    expect(payload?.state).toBe('done')
    expect(payload?.agentType).toBe('kimi')
    expect(payload?.interrupted).toBe(true)
  })

  it('marks the lead pane done on lead Stop', () => {
    const state = createHookListenerState()
    const payload = normalizeKimiEvent(state, 'Stop', '', 'pane-1', {
      transcript_path: LEAD_TRANSCRIPT
    })
    expect(payload?.state).toBe('done')
    expect(payload?.agentType).toBe('kimi')
    expect(payload?.interrupted).toBeUndefined()
    expect(payload?.mainAgent).toBeUndefined()
  })
})
