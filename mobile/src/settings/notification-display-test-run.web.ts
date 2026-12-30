import * as z from 'zod'
import { askApp, askAppFor } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import type { NotificationDisplayTestResult } from './notification-display-test-result'

const resultSchema = z.object({
  message: z.string().nullable(),
  outdatedHostIds: z.array(z.string())
})

/** The app sends it, over the connections this screen holds open. */
export async function startNotificationDisplayTest(
  _hostIds: unknown,
  _clients: unknown,
  signal: AbortSignal
): Promise<NotificationDisplayTestResult> {
  const run = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const stop = (): void =>
    void askApp({ action: 'stop-notification-test', run }).catch(() => undefined)
  signal.addEventListener('abort', stop, { once: true })
  try {
    return resultSchema.parse(await askAppFor({ action: 'notification-test', run }))
  } finally {
    signal.removeEventListener('abort', stop)
  }
}
