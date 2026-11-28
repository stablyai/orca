import { describe, expect, it } from 'vitest'
import type { AutomationBotTarget } from '../../../../shared/automation-bot-target'
import { eventThreadAsk } from './runtime-automation-target'

const ORIGIN = { source: 'slack', externalId: 'T1:C1:1.2', sessionId: 's1' } as const
const asked: AutomationBotTarget = { botId: 'b1', runsIn: 'new', resultsTo: 'thread' }

describe('the event-thread capability check', () => {
  it("skips a thread's own automation with no events, which answers through that thread's chat", () => {
    expect(eventThreadAsk(asked, { originThread: ORIGIN }, undefined)).toBeUndefined()
  })

  it('still checks an automation events start', () => {
    expect(eventThreadAsk(asked, { originThread: ORIGIN }, [{}])).toBe(asked)
    expect(eventThreadAsk(asked, {}, undefined)).toBe(asked)
  })
})
