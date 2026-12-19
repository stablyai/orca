import { describe, expect, it } from 'vitest'
import {
  BOT_SETTINGS_OPEN_PANE_KEY,
  botSettingsPaneKey,
  readBotSettingsPaneKey
} from './bot-items-page-host'

describe('bot settings pane key', () => {
  it('names settings alone when no chat lies beneath', () => {
    expect(botSettingsPaneKey()).toBe(BOT_SETTINGS_OPEN_PANE_KEY)
    expect(botSettingsPaneKey(null)).toBe(BOT_SETTINGS_OPEN_PANE_KEY)
    expect(readBotSettingsPaneKey(BOT_SETTINGS_OPEN_PANE_KEY)).toEqual({ chatPane: null })
  })

  it('round-trips the chat that settings opens over', () => {
    const key = botSettingsPaneKey('chat:abc')
    expect(key).not.toBe(BOT_SETTINGS_OPEN_PANE_KEY)
    expect(readBotSettingsPaneKey(key)).toEqual({ chatPane: 'chat:abc' })
  })

  it('does not read other pane keys as settings', () => {
    expect(readBotSettingsPaneKey('bot-items')).toBeNull()
    expect(readBotSettingsPaneKey('chat:abc')).toBeNull()
    expect(readBotSettingsPaneKey(undefined)).toBeNull()
    expect(readBotSettingsPaneKey(null)).toBeNull()
  })
})
