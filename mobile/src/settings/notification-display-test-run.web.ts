import * as z from 'zod'
import { askAppFor } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import type { NotificationDisplayTestResult } from './notification-display-test-result'

const resultSchema = z.object({
  message: z.string().nullable(),
  outdatedHostIds: z.array(z.string())
})

/** The app sends it, over the connections this screen holds open. */
export async function startNotificationDisplayTest(): Promise<NotificationDisplayTestResult> {
  return resultSchema.parse(await askAppFor({ action: 'notification-test' }))
}
