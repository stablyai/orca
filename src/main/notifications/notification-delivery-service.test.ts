import { describe, expect, it } from 'vitest'
import { createNotificationDeliveryService } from './notification-delivery-service'
import type { NotificationSettings } from '../../shared/notifications/notification-settings-types'

const ENABLED_SETTINGS: NotificationSettings = {
  enabled: true,
  agentTaskComplete: true,
  agentNeedsInput: true,
  terminalBell: true,
  suppressWhenFocused: false,
  customSoundId: 'system',
  customSoundPath: null,
  customSoundVolume: 1,
  mutedNotificationSourceIds: [],
  notifyHiddenWorkspaces: true,
  dockUnreadBadge: true
}

describe('calendar-reminder notification opt-in gate', () => {
  it('rejects calendar-reminder dispatches unless Calendar opt-in is enabled', () => {
    let calendarEnabled = false
    let deliveredCount = 0

    const service = createNotificationDeliveryService({
      readNotificationSettings: () => ENABLED_SETTINGS,
      isCalendarReminderEnabled: () => calendarEnabled,
      findActiveWindow: () => null,
      isWindowVisible: () => false,
      isAppFocused: () => false,
      setTrayAttention: () => undefined,
      isNotificationSupported: () => true,
      dispatchMobileNotification: null,
      readAuthorizationStatus: async () => 'authorized',
      recordDeliveryOutcome: () => undefined,
      deliverNative: () => {
        deliveredCount += 1
        return { delivered: true }
      },
      platform: 'win32',
      now: () => 1_700_000_000_000
    })

    const request = {
      source: 'calendar-reminder' as const,
      notificationId: 'calendar-todo:todo-1@2026-12-25T10:30',
      attentionKey: 'calendar-reminder:todo-1@2026-12-25T10:30',
      reminderTitle: 'Pay invoice',
      reminderBody: 'Due at 10:30'
    }

    expect(service.dispatch(request)).toEqual({ delivered: false, reason: 'source-disabled' })
    expect(deliveredCount).toBe(0)

    calendarEnabled = true
    expect(service.dispatch(request)).toEqual({ delivered: true })
    expect(deliveredCount).toBe(1)
  })
})
