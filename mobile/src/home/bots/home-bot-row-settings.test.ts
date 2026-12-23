import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import type { HomeBotRow } from './home-bot-rows'
import { homeBotRowSettings, homeBotSettingsTarget } from './home-bot-row-settings'

const row = (fields: Partial<HomeBotRow> & { kind: string }) => fields as unknown as HomeBotRow

describe('Home bot row settings', () => {
  it('is absent for an unreachable bot and for rows that are not your bots', () => {
    const onOpen = vi.fn()
    expect(
      homeBotRowSettings(row({ kind: 'bot', offline: true, takesSettings: true }), true, onOpen)
    ).toBeUndefined()
    expect(homeBotRowSettings(row({ kind: 'shared' }), true, onOpen)).toBeUndefined()
    expect(homeBotRowSettings(row({ kind: 'group' }), true, onOpen)).toBeUndefined()
    expect(onOpen).not.toHaveBeenCalled()
  })

  it("is absent while its computer can't open settings", () => {
    const onOpen = vi.fn()
    // An older computer, or one not read live yet (a kept row).
    expect(homeBotRowSettings(row({ kind: 'bot', key: 'b1' }), true, onOpen)).toBeUndefined()
    expect(onOpen).not.toHaveBeenCalled()
  })
})

describe("a long-pressed Home bot's menu", () => {
  const scout = row({ kind: 'bot', key: 'mac\nbot:a', title: 'Scout', takesSettings: true })
  const pilot = row({ kind: 'bot', key: 'mac\nbot:b', title: 'Pilot', takesSettings: true })

  it("opens the long-pressed bot's settings, found by its key, never another's", () => {
    const onOpen = vi.fn()
    homeBotSettingsTarget([scout, pilot], 'mac\nbot:b', onOpen)?.open()
    expect(onOpen).toHaveBeenCalledWith(pilot, BOT_SETTINGS_OPEN_PANE_KEY)
    expect(onOpen).not.toHaveBeenCalledWith(scout, expect.anything())
  })

  it('is gone once the bot leaves the rows or can no longer open its settings', () => {
    const onOpen = vi.fn()
    expect(homeBotSettingsTarget([scout], 'mac\nbot:b', onOpen)).toBeUndefined()
    // Its computer dropped, or it is read from before this connection.
    const down = row({ ...pilot, offline: true } as never)
    expect(homeBotSettingsTarget([scout, down], 'mac\nbot:b', onOpen)).toBeUndefined()
    const kept = row({ ...pilot, takesSettings: undefined } as never)
    expect(homeBotSettingsTarget([scout, kept], 'mac\nbot:b', onOpen)).toBeUndefined()
    expect(onOpen).not.toHaveBeenCalled()
  })
})
