import { expect, it } from 'vitest'
import {
  normalizeNotificationSettings,
  persistedNotificationSettingsRepaired
} from './onboarding-normalization'

it('keeps agent popups opt-in when loading older profiles and round-trips an explicit choice', () => {
  const original = normalizeNotificationSettings({})
  const legacy = { ...original, windowsAgentPopups: undefined }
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
