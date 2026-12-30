import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  usesCustomNotificationSound,
  usesWindowsAgentPopup
} from '#shared/notifications/notification-settings-types'
import { translate } from '@/i18n/i18n'

type SystemNotificationSettingsCopy = {
  failureTitle: string
  failureDescription: string
}

function getSystemNotificationSettingsCopy(
  platform: NodeJS.Platform
): SystemNotificationSettingsCopy | null {
  if (platform === 'darwin') {
    return {
      failureTitle: translate(
        'auto.components.settings.notification.settings.copy.macFailureTitle',
        'macOS did not show the notification'
      ),
      failureDescription: translate(
        'auto.components.settings.notification.settings.copy.macFailureDescription',
        'Enable Allow notifications for Orca in System Settings.'
      )
    }
  }

  if (platform === 'win32') {
    return {
      failureTitle: translate(
        'auto.components.settings.notification.settings.copy.windowsFailureTitle',
        'Windows did not show the notification'
      ),
      failureDescription: translate(
        'auto.components.settings.notification.settings.copy.windowsFailureDescription',
        'Enable notifications for Orca in Windows Settings.'
      )
    }
  }

  return null
}

type NotificationTestOutcome = 'delivered' | 'not-displayed' | 'not-sent'

type SendTestNotificationOptions = {
  /** Inline delivery cards replace ambiguous macOS banner-check toasts that could contradict them. */
  suppressSystemPermissionToasts?: boolean
}

export async function sendNotificationSettingsTestNotification(
  notificationSettings: GlobalSettings['notifications'],
  volumeDraft: number,
  options?: SendTestNotificationOptions
): Promise<NotificationTestOutcome> {
  const permissionStatus = await window.api.notifications.getPermissionStatus()
  const popup = usesWindowsAgentPopup(permissionStatus.platform, notificationSettings, 'test')
  if (!popup && !permissionStatus.supported) {
    toast.error(
      translate(
        'auto.components.settings.NotificationsPane.c83b05a055',
        'Notifications are not supported on this system'
      )
    )
    return 'not-sent'
  }

  const result = await window.api.notifications.dispatch({
    source: 'test',
    requireDisplayConfirmation: true
  })
  if (result.delivered) {
    const soundResult = usesCustomNotificationSound(notificationSettings.customSoundId)
      ? await window.api.notifications.playSound({
          force: true,
          volume: volumeDraft
        })
      : null
    if (soundResult && !soundResult.played && soundResult.reason !== 'deduped') {
      toast.error(
        translate(
          'auto.components.settings.NotificationsPane.98d70fb261',
          'Custom notification sound could not be played'
        )
      )
      return 'delivered'
    }
    if (options?.suppressSystemPermissionToasts) {
      return 'delivered'
    }
    const settingsCopy = getSystemNotificationSettingsCopy(permissionStatus.platform)
    if (permissionStatus.platform === 'darwin' && settingsCopy) {
      toast.message(
        translate(
          'auto.components.settings.NotificationsPane.7f45542625',
          'Test notification requested'
        ),
        {
          description: translate(
            'auto.components.settings.NotificationsPane.115437bc35',
            'If no macOS banner appeared, enable Allow notifications for Orca.'
          ),
          action: {
            label: translate(
              'auto.components.settings.NotificationsPane.145227ca2b',
              'Open Settings'
            ),
            onClick: () => {
              void window.api.notifications.openSystemSettings()
            }
          }
        }
      )
      return 'delivered'
    }
    toast.success(
      translate('auto.components.settings.NotificationsPane.d3d54e0915', 'Test notification sent')
    )
    return 'delivered'
  }

  if (!popup && (result.reason === 'not-displayed' || result.reason === 'blocked-by-system')) {
    if (options?.suppressSystemPermissionToasts) {
      return 'not-displayed'
    }
    const settingsCopy = getSystemNotificationSettingsCopy(permissionStatus.platform)
    if (settingsCopy) {
      toast.error(settingsCopy.failureTitle, {
        description: settingsCopy.failureDescription,
        action: {
          label: translate(
            'auto.components.settings.NotificationsPane.145227ca2b',
            'Open Settings'
          ),
          onClick: () => {
            void window.api.notifications.openSystemSettings()
          }
        }
      })
    } else {
      toast.error(
        translate(
          'auto.components.settings.NotificationsPane.0cb93240b8',
          'System did not show the notification'
        ),
        {
          description: translate(
            'auto.components.settings.NotificationsPane.4676a95bc3',
            'Check your desktop notification settings for Orca.'
          )
        }
      )
    }
    return 'not-displayed'
  }

  toast.error(
    result.reason === 'disabled'
      ? translate(
          'auto.components.settings.NotificationsPane.6fc3781729',
          'Notifications are disabled'
        )
      : translate(
          'auto.components.settings.NotificationsPane.406feb0aa6',
          'Test notification was not delivered'
        )
  )
  return 'not-sent'
}
