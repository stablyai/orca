import * as z from 'zod'
import { askAppFor } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import type { NotificationSettingsOperations } from './notification-settings-operations'

const permissionSchema = z.object({
  granted: z.boolean(),
  status: z.string(),
  canAskAgain: z.boolean(),
  authorizationReflectsUserChoice: z.boolean()
})
const preferenceSchema = z.object({ enabled: z.boolean() })

export const nativeNotificationSettingsOperations: NotificationSettingsOperations = {
  permission: async (request) =>
    permissionSchema.parse(
      await askAppFor({ action: 'notification-permission', request: request === true })
    ),
  preference: async (enabled) =>
    preferenceSchema.parse(
      await askAppFor({
        action: 'notification-preference',
        ...(enabled === undefined ? {} : { enabled })
      })
    ),
  openSettings: () => askAppFor({ action: 'open-system-settings' })
}
