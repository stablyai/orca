import { describe, expect, it } from 'vitest'
import { getDefaultNotificationSettings } from '#shared/notifications/notification-settings-defaults'
import { DESK_CHECKS } from '#shared/settings/desktop-settings-field-checks'
import {
  normalizeNotificationSettings,
  persistedNotificationSettingsRepaired
} from './onboarding-normalization'

describe('notification settings multiAgentNotificationMode persistence and normalization', () => {
  it('defaults multiAgentNotificationMode to progress', () => {
    expect(getDefaultNotificationSettings().multiAgentNotificationMode).toBe('progress')
    expect(normalizeNotificationSettings({}).multiAgentNotificationMode).toBe('progress')
  })

  it('preserves valid modes and repairs invalid modes to progress', () => {
    const finalOnly = normalizeNotificationSettings({
      multiAgentNotificationMode: 'final-completion'
    })
    expect(finalOnly.multiAgentNotificationMode).toBe('final-completion')

    const progress = normalizeNotificationSettings({
      multiAgentNotificationMode: 'progress'
    })
    expect(progress.multiAgentNotificationMode).toBe('progress')

    const invalid = normalizeNotificationSettings({
      multiAgentNotificationMode: 'invalid-mode'
    })
    expect(invalid.multiAgentNotificationMode).toBe('progress')
  })

  it('does not flag pre-upgrade profiles omitting multiAgentNotificationMode as repaired', () => {
    const legacySaved = {
      enabled: true,
      agentTaskComplete: true,
      agentNeedsInput: true,
      terminalBell: false,
      suppressWhenFocused: true,
      customSoundId: 'system',
      customSoundPath: null,
      customSoundVolume: 100,
      mutedNotificationSourceIds: [],
      notifyHiddenWorkspaces: false,
      dockUnreadBadge: false
    }
    const normalized = normalizeNotificationSettings(legacySaved)
    expect(normalized.multiAgentNotificationMode).toBe('progress')
    expect(persistedNotificationSettingsRepaired(legacySaved, normalized)).toBe(false)

    const corrupted = { ...legacySaved, multiAgentNotificationMode: 'bogus' }
    expect(
      persistedNotificationSettingsRepaired(corrupted, normalizeNotificationSettings(corrupted))
    ).toBe(true)
  })

  it('accepts valid multiAgentNotificationMode values in desktop IPC field checks', () => {
    expect(DESK_CHECKS.notifications({ multiAgentNotificationMode: 'progress' }, true, {})).toBe(
      true
    )
    expect(
      DESK_CHECKS.notifications({ multiAgentNotificationMode: 'final-completion' }, true, {})
    ).toBe(true)
    expect(DESK_CHECKS.notifications({ multiAgentNotificationMode: 'bogus' }, true, {})).toBe(false)
  })
})
