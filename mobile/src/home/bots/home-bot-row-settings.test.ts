import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import { mobileBotRowActions } from '../../bots/mobile-bot-row-actions'
import type { HomeBotRow } from './home-bot-rows'
import { homeBotRowSettings, homeBotSettingsTarget } from './home-bot-row-settings'

const row = (fields: Partial<HomeBotRow> & { kind: string }) => fields as unknown as HomeBotRow

describe('Home bot row settings', () => {
  it('opens the bot with its settings pane', () => {
    const onOpen = vi.fn()
    const bot = row({ kind: 'bot', key: 'b1', takesSettings: true })
    homeBotRowSettings(bot, true, onOpen)?.()
    expect(onOpen).toHaveBeenCalledWith(bot, BOT_SETTINGS_OPEN_PANE_KEY)
  })

  it('is offered to VoiceOver as the row action that opens settings', () => {
    const onOpen = vi.fn()
    const bot = row({ kind: 'bot', key: 'b1', takesSettings: true })
    const actions = mobileBotRowActions(
      undefined,
      'Settings',
      homeBotRowSettings(bot, true, onOpen)
    )
    expect(actions.accessibilityActions).toEqual([{ name: 'settings', label: 'Settings' }])
    actions.onAccessibilityAction?.({ nativeEvent: { actionName: 'settings' } } as never)
    expect(onOpen).toHaveBeenCalledWith(bot, BOT_SETTINGS_OPEN_PANE_KEY)
  })

  it('is absent where the list opens rows for something else, like Feed\u2019s side chat picker', () => {
    const onOpen = vi.fn()
    expect(
      homeBotRowSettings(row({ kind: 'bot', key: 'b1', takesSettings: true }), false, onOpen)
    ).toBeUndefined()
    expect(mobileBotRowActions(undefined, 'Settings', undefined)).toEqual({})
  })

  it('is absent for an unreachable bot and for rows that are not your bots', () => {
    const onOpen = vi.fn()
    expect(
      homeBotRowSettings(row({ kind: 'bot', offline: true, takesSettings: true }), true, onOpen)
    ).toBeUndefined()
    expect(homeBotRowSettings(row({ kind: 'shared' }), true, onOpen)).toBeUndefined()
    expect(homeBotRowSettings(row({ kind: 'group' }), true, onOpen)).toBeUndefined()
    expect(onOpen).not.toHaveBeenCalled()
  })

  it("is absent, with its screen reader action, while its computer can't open settings", () => {
    const onOpen = vi.fn()
    // An older computer, or one not read live yet (a kept row).
    const onSettings = homeBotRowSettings(row({ kind: 'bot', key: 'b1' }), true, onOpen)
    expect(onSettings).toBeUndefined()
    expect(mobileBotRowActions(undefined, 'Settings', onSettings)).toEqual({})
    expect(onOpen).not.toHaveBeenCalled()
  })
})

describe("a long-pressed Home bot's menu", () => {
  const scout = row({ kind: 'bot', key: 'mac\nbot:a', title: 'Scout', takesSettings: true })
  const pilot = row({ kind: 'bot', key: 'mac\nbot:b', title: 'Pilot', takesSettings: true })

  it("names the bot and opens that bot's settings, found by its key", () => {
    const onOpen = vi.fn()
    const target = homeBotSettingsTarget([scout, pilot], 'mac\nbot:b', onOpen)
    expect(target?.title).toBe('Pilot')
    target?.open()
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
