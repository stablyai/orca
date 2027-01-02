import type { NotificationTranslator } from '#shared/notifications/agent-failure-notification-body'
import type { NotificationDispatchRequest } from '#shared/notifications/notification-settings-types'
import { getMainLanguageTag } from '../i18n/main-language-tag'
import {
  buildNotificationOptions as buildSharedNotificationOptions,
  notificationNeedsSlackReplyCheck
} from '#shared/notifications/notification-options'

export { notificationNeedsSlackReplyCheck }

export function buildNotificationOptions(
  args: NotificationDispatchRequest,
  translate?: NotificationTranslator
): ReturnType<typeof buildSharedNotificationOptions> {
  return buildSharedNotificationOptions(args, translate, getMainLanguageTag())
}
