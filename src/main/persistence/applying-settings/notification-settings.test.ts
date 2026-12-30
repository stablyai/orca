import { expect, it } from 'vitest'
import {
  normalizeNotificationSettings,
  persistedNotificationSettingsRepaired
} from './onboarding-normalization'

it('keeps agent popups opt-in when loading older profiles and round-trips an explicit choice', () => {
  const original = normalizeNotificationSettings({})
  const legacy = {
    ...original,
    windowsAgentPopups: undefined,
    windowsAgentPopupDisplay: undefined,
    windowsAgentPopupPosition: undefined
  }
  expect(persistedNotificationSettingsRepaired(legacy, normalizeNotificationSettings(legacy))).toBe(
    false
  )
  expect(normalizeNotificationSettings({ windowsAgentPopups: 'true' }).windowsAgentPopups).toBe(
    false
  )
  expect(
    normalizeNotificationSettings({ ...original, windowsAgentPopups: true }).windowsAgentPopups
  ).toBe(true)
})

it('retains a display ID while disconnected and restores placement defaults for invalid data', () => {
  const saved = normalizeNotificationSettings({
    windowsAgentPopupDisplay: 0,
    windowsAgentPopupPosition: 'top-left'
  })
  expect(saved.windowsAgentPopupDisplay).toBe(0)
  expect(saved.windowsAgentPopupPosition).toBe('top-left')
  expect(
    normalizeNotificationSettings({ windowsAgentPopupDisplay: 'primary' }).windowsAgentPopupDisplay
  ).toBe('primary')

  expect(
    normalizeNotificationSettings({ windowsAgentPopupDisplay: -1 }).windowsAgentPopupDisplay
  ).toBe('window')

  const malformed = normalizeNotificationSettings({
    windowsAgentPopupDisplay: '0',
    windowsAgentPopupPosition: 'other'
  })
  expect(malformed.windowsAgentPopupDisplay).toBe('window')
  expect(malformed.windowsAgentPopupPosition).toBe('bottom-right')
})
