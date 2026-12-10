import { describe, expect, it } from 'vitest'
import { automationWontFire } from './automation-wont-fire'

const BOT = { id: 'bot-1', name: 'Scout', slack: undefined }
const automationOn = (source: 'webhook' | 'slack', event: string) => ({
  dtstart: 1,
  bot: { botId: BOT.id },
  on: [{ source, event }]
})

describe('automationWontFire on a computer signed out of Orca', () => {
  it("doesn't pause a webhook rule this computer's local webhooks take", () => {
    expect(automationWontFire(automationOn('webhook', 'call'), [BOT], true, true, true)).toBeNull()
  })

  it('pauses a webhook rule with local webhooks off, and a Slack rule either way', () => {
    const paused = 'Runs on its schedule only: its events are paused while signed out of Orca'
    expect(automationWontFire(automationOn('webhook', 'call'), [BOT], true, true)?.label).toBe(
      paused
    )
    expect(
      automationWontFire(automationOn('slack', 'mentioned'), [BOT], true, true, true)?.label
    ).toBe(paused)
  })
})
