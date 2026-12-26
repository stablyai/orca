import { describe, expect, it } from 'vitest'
import { getDefaultNotificationSettings } from '../../../shared/notifications/notification-settings-defaults'
import {
  normalizeNotificationSettings,
  persistedNotificationSettingsRepaired
} from './onboarding-normalization'

describe('normalizeNotificationSettings notifyOnlyWhenTabAgentsDone', () => {
  it('defaults to false and preserves explicit boolean values', () => {
    expect(getDefaultNotificationSettings().notifyOnlyWhenTabAgentsDone).toBe(false)
    expect(normalizeNotificationSettings({}).notifyOnlyWhenTabAgentsDone).toBe(false)
    expect(
      normalizeNotificationSettings({ notifyOnlyWhenTabAgentsDone: true })
        .notifyOnlyWhenTabAgentsDone
    ).toBe(true)
    expect(
      normalizeNotificationSettings({ notifyOnlyWhenTabAgentsDone: 'yes' })
        .notifyOnlyWhenTabAgentsDone
    ).toBe(false)
  })

  it('does not flag pre-upgrade profiles missing notifyOnlyWhenTabAgentsDone as repaired', () => {
    const { notifyOnlyWhenTabAgentsDone: _omitted, ...legacyNotifications } =
      getDefaultNotificationSettings()
    const normalized = normalizeNotificationSettings(legacyNotifications)
    expect(persistedNotificationSettingsRepaired(legacyNotifications, normalized)).toBe(false)
  })
})
