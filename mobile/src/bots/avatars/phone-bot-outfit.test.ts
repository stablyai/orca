import { describe, expect, it } from 'vitest'
import { botTidyUp } from '../../../../src/shared/bots/soul-memory/bot-tidy-up'
import { tidyUpLine } from '../settings/bot-settings-lines'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import { phoneBotSchema } from '../core/host-bots-operations'

const BOT = {
  id: 'b1',
  name: 'Perf',
  folder: 'perf',
  folderWorkspaceId: 'fw-1',
  avatar: 'mascot:D1',
  paused: false,
  agent: 'claude',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null
}

const interpolate = (_key: string, fallback: string, values?: Record<string, unknown>) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, k) => String(values?.[k] ?? ''))

describe('phoneBotSchema', () => {
  it('keeps an outfit the phone draws', () => {
    expect(phoneBotSchema.parse({ ...BOT, avatarOutfit: 'tie' }).avatarOutfit).toBe('tie')
  })

  it("draws a newer host's outfit the phone can't draw as none, keeping the bot", () => {
    const bot = phoneBotSchema.parse({ ...BOT, avatarOutfit: 'snorkel' })
    expect(bot.id).toBe('b1')
    expect(mobileBotAvatarSource(bot)).toEqual({ kind: 'mascot', id: 'D1' })
  })

  it('keeps a custom Memory upkeep time and defaults old bots without one to 3:00 AM', () => {
    const custom = phoneBotSchema.parse({
      ...BOT,
      tidyUp: { on: true, every: 'week', at: '22:30' }
    })
    expect(botTidyUp(custom)).toEqual({ on: true, every: 'week', at: '22:30' })
    expect(tidyUpLine(botTidyUp(custom), undefined, interpolate, 'en-US')).toBe(
      'Every 7 days after 10:30 PM'
    )

    const legacy = phoneBotSchema.parse({ ...BOT, tidyUp: { on: true } })
    expect(botTidyUp(legacy)).toEqual({ on: true, every: 'night', at: '03:00' })
    expect(tidyUpLine(botTidyUp(legacy), undefined, interpolate, 'en-US')).toBe(
      'Every day after 3:00 AM'
    )
  })
})
