import { describe, expect, it } from 'vitest'
import type { AutomationEventTrigger } from '../../../../../shared/automation-event-triggers'
import { automationWontFire } from './automation-wont-fire'

const BOT = { id: 'bot-1', name: 'Scout' }
const WEBHOOK = { source: 'webhook', event: 'call' } as const
const SLACK = { source: 'slack', event: 'mentioned' } as const
const automationOn = (rule: Pick<AutomationEventTrigger, 'source' | 'event'>) => ({
  dtstart: 1,
  bot: { botId: BOT.id },
  on: [rule]
})

describe('automationWontFire on a computer signed out of Orca', () => {
  it("doesn't pause a webhook rule this computer's local webhooks take", () => {
    expect(automationWontFire(automationOn(WEBHOOK), [BOT], true, true, true)).toBeNull()
  })

  it('pauses a webhook rule with local webhooks off, and a Slack rule either way', () => {
    const paused = 'Runs on its schedule only: its events are paused while signed out of Orca'
    expect(automationWontFire(automationOn(WEBHOOK), [BOT], true, true)?.label).toBe(paused)
    expect(automationWontFire(automationOn(SLACK), [BOT], true, true, true)?.label).toBe(paused)
  })
})
