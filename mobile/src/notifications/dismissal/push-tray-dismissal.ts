import { readNativeNotificationData } from '../payload-identity/native-notification-data'
import * as Notifications from 'expo-notifications'
import { isAgentSessionQuestionAttentionKey } from '#shared/agent-session/view/agent-session-attention'
import { botAccessRequestIdOfNotice } from '#shared/bots/access/bot-access-request'
import { producerNotificationId } from '#shared/notifications/notification-delivery-id'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import { readOrcaPushPayload, type OrcaPushPayload } from '../payload-identity/push-payload'
import {
  redactedPushNotificationId,
  rememberPushDismissals,
  wasPushDismissed
} from './push-dismissal-watermarks'

async function dismissMatchingPresentedPushes(
  matches: (
    payload: OrcaPushPayload,
    notification: Notifications.Notification
  ) => boolean | Promise<boolean>
): Promise<void> {
  const presented = await Notifications.getPresentedNotificationsAsync()
  await Promise.all(
    presented.map(async (notification) => {
      const payload = readOrcaPushPayload(readNativeNotificationData(notification.request))
      if (payload && (await matches(payload, notification))) {
        await Notifications.dismissNotificationAsync(notification.request.identifier)
      }
    })
  )
}

function isIndependentActionableNotice(payload: OrcaPushPayload): boolean {
  const producerId = producerNotificationId(payload.notificationId, payload.executionHost)
  return (
    isAgentSessionQuestionAttentionKey(producerId) ||
    botAccessRequestIdOfNotice(producerId) !== null
  )
}

function isAtOrBeforeTappedNotification(
  candidate: OrcaPushPayload,
  candidateDate: number,
  tapped: OrcaPushPayload,
  tappedDate: number
): boolean {
  if (
    tapped.notificationEpoch !== undefined &&
    candidate.notificationEpoch === tapped.notificationEpoch &&
    tapped.notificationSeq !== undefined &&
    candidate.notificationSeq !== undefined
  ) {
    return candidate.notificationSeq <= tapped.notificationSeq
  }
  return (
    Number.isFinite(candidateDate) &&
    candidateDate > 0 &&
    Number.isFinite(tappedDate) &&
    tappedDate > 0 &&
    candidateDate <= tappedDate
  )
}

/** Clear older presented notifications for the same thread on tap without recording a cross-device read. */
export async function dismissPresentedThreadPushNotifications(
  tapped: Pick<Notifications.Notification, 'request' | 'date'>
): Promise<void> {
  const target = readOrcaPushPayload(readNativeNotificationData(tapped.request))
  if (
    !target ||
    target.kind === 'dismiss' ||
    !target.paneKey ||
    isIndependentActionableNotice(target)
  ) {
    return
  }
  const targetPaneKey = toHostSessionPaneKey(target.paneKey)
  await dismissMatchingPresentedPushes(
    (candidate, notification) =>
      candidate.kind !== 'dismiss' &&
      candidate.hostFingerprint === target.hostFingerprint &&
      candidate.executionHost === target.executionHost &&
      candidate.paneKey !== undefined &&
      toHostSessionPaneKey(candidate.paneKey) === targetPaneKey &&
      !isIndependentActionableNotice(candidate) &&
      isAtOrBeforeTappedNotification(candidate, notification.date, target, tapped.date)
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
