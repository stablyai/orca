import { createHash } from 'node:crypto'
import type { PushNotification } from '@orca-cloud/push-contract/send-messages'

export type PushOrcaData = {
  kind?: 'alert' | 'dismiss' | 'badge'
  hostFingerprint: string
  worktreeId?: string
  paneKey?: string
  executionHost?: string
  notificationId?: string
  notificationSeq: number
  notificationEpoch: string
  source: string
  agentState: string | null
  category?: PushNotification['category']
  prompt?: PushNotification['prompt']
  replyTarget?: PushNotification['replyTarget']
}

export type PushDelivery = {
  expiresAt: number
  sound?: boolean
  /** The phone's total across hosts, filled in at send time for the badge kind. */
  badge?: number
  registrationId: string
  hostFingerprint: string
  title: string
  body: string
  collapseId: string
  orca: PushOrcaData
}

export function collapseIdFor(notification: PushNotification, hostFingerprint: string): string {
  const identity =
    notification.notificationId === undefined
      ? [notification.notificationEpoch, notification.notificationSeq]
      : notification.notificationId
  return createHash('sha256')
    .update(JSON.stringify([hostFingerprint, identity]))
    .digest('hex')
}

export function buildPushDelivery(input: {
  expiresAt: number
  registrationId: string
  hostFingerprint: string
  notification: PushNotification
}): PushDelivery {
  const { notification, hostFingerprint } = input
  return {
    ...(notification.sound === false ? { sound: false } : {}),
    expiresAt: input.expiresAt,
    registrationId: input.registrationId,
    hostFingerprint,
    title: notification.title,
    body: notification.body,
    collapseId: collapseIdFor(notification, hostFingerprint),
    orca: {
      ...(notification.kind ? { kind: notification.kind } : {}),
      ...(notification.kind === 'dismiss'
        ? {}
        : {
            ...(notification.category ? { category: notification.category } : {}),
            ...(notification.prompt ? { prompt: notification.prompt } : {}),
            ...(notification.replyTarget ? { replyTarget: notification.replyTarget } : {})
          }),
      hostFingerprint,
      ...(notification.paneKey === undefined ? {} : { paneKey: notification.paneKey }),
      ...(notification.worktreeId === undefined ? {} : { worktreeId: notification.worktreeId }),
      ...(notification.executionHost === undefined
        ? {}
        : { executionHost: notification.executionHost }),
      ...(notification.notificationId === undefined
        ? {}
        : { notificationId: notification.notificationId }),
      notificationSeq: notification.notificationSeq,
      notificationEpoch: notification.notificationEpoch,
      source: notification.source,
      agentState: notification.agentState
    }
  }
}

export function orcaDataStrings(orca: PushOrcaData): Record<string, string> {
  return Object.fromEntries(
    Object.entries(orca)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [
        key,
        typeof value === 'object' ? JSON.stringify(value) : String(value)
      ])
  )
}
