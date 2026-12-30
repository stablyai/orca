import { readNativeNotificationData } from '../payload-identity/native-notification-data'
import * as Notifications from 'expo-notifications'
import { readOrcaPushPayload, type OrcaPushPayload } from '../payload-identity/push-payload'
import {
  redactedPushNotificationId,
  rememberPushDismissals,
  wasPushDismissed
} from './push-dismissal-watermarks'

async function dismissMatchingPresentedPushes(
  matches: (payload: OrcaPushPayload) => boolean | Promise<boolean>
): Promise<void> {
  const presented = await Notifications.getPresentedNotificationsAsync()
  await Promise.all(
    presented.map(async (notification) => {
      const payload = readOrcaPushPayload(readNativeNotificationData(notification.request))
      if (payload && (await matches(payload))) {
        await Notifications.dismissNotificationAsync(notification.request.identifier)
      }
    })
  )
}

export function dismissRememberedPushNotifications(
  hostFingerprint: string,
  confirmed: readonly OrcaPushPayload[]
): Promise<void> {
  return dismissMatchingPresentedPushes(async (payload) => {
    if (payload.hostFingerprint !== hostFingerprint) {
      return false
    }
    return (
      confirmed.some(
        (fence) =>
          fence.notificationId === payload.notificationId &&
          fence.notificationEpoch === payload.notificationEpoch &&
          fence.notificationSeq !== undefined &&
          payload.notificationSeq !== undefined &&
          fence.notificationSeq >= payload.notificationSeq
      ) || wasPushDismissed(payload)
    )
  })
}

// Pushes shown while Orca was closed are absent from the local scheduling registry.
export async function dismissPresentedPushNotification(
  notificationId: string,
  hostFingerprint: string,
  fence?: { notificationEpoch?: string; notificationSeq?: number }
): Promise<void> {
  const redacted = redactedPushNotificationId(notificationId)
  const matchingIds = redacted === notificationId ? [notificationId] : [notificationId, redacted]
  if (fence) {
    await rememberPushDismissals(
      matchingIds.map((id) => ({
        hostFingerprint,
        notificationId: id,
        notificationEpoch: fence.notificationEpoch,
        notificationSeq: fence.notificationSeq
      }))
    )
  }
  await dismissMatchingPresentedPushes((payload) => {
    if (payload.hostFingerprint !== hostFingerprint) {
      return false
    }
    return (
      payload.notificationId !== undefined &&
      (fence?.notificationEpoch && fence.notificationSeq !== undefined
        ? payload.notificationEpoch === fence.notificationEpoch &&
          payload.notificationSeq !== undefined &&
          payload.notificationSeq <= fence.notificationSeq
        : payload.notificationEpoch === undefined && payload.notificationSeq === undefined) &&
      (matchingIds.includes(payload.notificationId) ||
        (notificationId === redacted &&
          redactedPushNotificationId(payload.notificationId) === redacted))
    )
  })
}
