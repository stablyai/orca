import * as z from 'zod'
import { askApp, askAppFor } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import type { NotificationDeliveryPreferences } from '../notifications/delivery-policy/notification-delivery-preferences'

const deliverySchema = z.object({
  onlyWhenDesktopAway: z.boolean(),
  onlyWhenAgentNeedsInput: z.boolean(),
  sound: z.boolean(),
  suppressWhileViewing: z.boolean()
})

export const readNotificationDelivery = async (): Promise<NotificationDeliveryPreferences> =>
  deliverySchema.parse(await askAppFor({ action: 'notification-delivery' }))

/** The app saves it and tells each computer. */
export async function saveNotificationDelivery(
  value: NotificationDeliveryPreferences
): Promise<void> {
  await askApp({ action: 'notification-delivery', value })
}
