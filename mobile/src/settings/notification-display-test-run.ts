import type { useAllHostClients } from '../transport/connection/use-all-host-clients'
import type { Translate } from '../i18n/mobile-i18n'
import type { NotificationDisplayTestResult } from './notification-display-test-result'
import { runNotificationDisplayTest } from './run-notification-display-test'

export function startNotificationDisplayTest(
  hostIds: readonly string[],
  clients: ReturnType<typeof useAllHostClients>,
  signal: AbortSignal,
  t: Translate
): Promise<NotificationDisplayTestResult> {
  const connected = clients.filter((entry) => entry.state === 'connected')
  return runNotificationDisplayTest({ paired: hostIds.length, connected, signal, t })
}
