import { describe, expect, it } from 'vitest'
import { getDefaultNotificationSettings } from '../../../shared/notifications/notification-settings-defaults'
import {
  normalizeNotificationSettings,
  persistedNotificationSettingsRepaired
} from './onboarding-normalization'

describe('normalizeNotificationSettings notifyOnlyWhenWorkspaceAgentsDone', () => {
  it('defaults to false and preserves explicit boolean values', () => {
    expect(getDefaultNotificationSettings().notifyOnlyWhenWorkspaceAgentsDone).toBe(false)
    expect(normalizeNotificationSettings({}).notifyOnlyWhenWorkspaceAgentsDone).toBe(false)
    expect(
      normalizeNotificationSettings({ notifyOnlyWhenWorkspaceAgentsDone: true })
        .notifyOnlyWhenWorkspaceAgentsDone
    ).toBe(true)
    expect(
      normalizeNotificationSettings({ notifyOnlyWhenWorkspaceAgentsDone: 'yes' })
        .notifyOnlyWhenWorkspaceAgentsDone
    ).toBe(false)
  })

  it('does not flag pre-upgrade profiles missing notifyOnlyWhenWorkspaceAgentsDone as repaired', () => {
    const { notifyOnlyWhenWorkspaceAgentsDone: _omitted, ...legacyNotifications } =
      getDefaultNotificationSettings()
    const normalized = normalizeNotificationSettings(legacyNotifications)
    expect(persistedNotificationSettingsRepaired(legacyNotifications, normalized)).toBe(false)
  })
})
