import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { readNativeNotificationData } from '../payload-identity/native-notification-data'
import * as Notifications from 'expo-notifications'
import { readOrcaPushPayload, type OrcaPushPayload } from '../payload-identity/push-payload'
import { rememberPushDismissals, wasPushDismissed } from './push-dismissal-watermarks'

const REDACTED_PUSH_ID_PATTERN = /^redacted:[0-9a-f]{64}$/

// Socket dismissals carry raw host ids, while redacted gateway pushes carry `redacted:<sha256(id)>`.
function dismissNotificationIds(notificationId: string): readonly string[] {
  return REDACTED_PUSH_ID_PATTERN.test(notificationId)
    ? [notificationId]
    : [notificationId, `redacted:${bytesToHex(sha256(notificationId))}`]
}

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
  const matchingIds = dismissNotificationIds(notificationId)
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
      (matchingIds.includes(payload.notificationId) ||
        (REDACTED_PUSH_ID_PATTERN.test(notificationId) &&
          dismissNotificationIds(payload.notificationId).includes(notificationId))) &&
      (fence?.notificationEpoch && fence.notificationSeq !== undefined
        ? payload.notificationEpoch === fence.notificationEpoch &&
          payload.notificationSeq !== undefined &&
          payload.notificationSeq <= fence.notificationSeq
        : payload.notificationEpoch === undefined && payload.notificationSeq === undefined)
    )
  })
}
