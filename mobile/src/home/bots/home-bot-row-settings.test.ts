import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import { mobileBotRowActions } from '../../bots/mobile-bot-row-actions'
import type { HomeBotRow } from './home-bot-rows'
import { homeBotRowSettings } from './home-bot-row-settings'

const row = (fields: Partial<HomeBotRow> & { kind: string }) => fields as unknown as HomeBotRow

describe('Home bot row settings button', () => {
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
