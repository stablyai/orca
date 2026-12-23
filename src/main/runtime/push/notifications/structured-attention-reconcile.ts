import type { DeliveredNotificationRecord } from './mobile-notification-dismissal-entries'

type RetireDelivery = (delivery: DeliveredNotificationRecord) => void

export function reconcileQuestion(
  deliveries: readonly DeliveredNotificationRecord[],
  sessionId: string,
  questionId: string | null,
  retire: RetireDelivery
): void {
  const session = `:${encodeURIComponent(sessionId)}:question:`
  const active = questionId === null ? null : `:question:${encodeURIComponent(questionId)}`
  for (const delivery of deliveries) {
    if (
      delivery.notificationId.includes(session) &&
      questionDeliverySession(delivery) === sessionId &&
      (active === null || !delivery.notificationId.endsWith(active))
    ) {
      retire(delivery)
    }
  }
}

/** Question keys carry the stable session ID even when a workspace is rekeyed. */
export function questionDeliverySession(delivery: DeliveredNotificationRecord): string | undefined {
  if (delivery.executionHost !== undefined || !delivery.notificationId.includes(':question:')) {
    return undefined
  }
  const parts = delivery.notificationId.split(':')
  if (parts.length !== 5 || parts[0] !== 'agent-attention' || parts[3] !== 'question') {
    return undefined
  }
  try {
    return decodeURIComponent(parts[2]!) || undefined
  } catch {
    return undefined
  }
}
