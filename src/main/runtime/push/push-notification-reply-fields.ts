import type { PushSendNotification } from './push-gateway-client'

export function notificationHasReplyFields(notification: PushSendNotification): boolean {
  return notification.replyTarget !== undefined || notification.category === 'orca.reply'
}

export function notificationWithoutReplyFields(
  notification: PushSendNotification
): PushSendNotification {
  if (!notificationHasReplyFields(notification)) {
    return notification
  }
  const { replyTarget: _replyTarget, category, ...rest } = notification
  return category === 'orca.reply' ? rest : { ...rest, category }
}
