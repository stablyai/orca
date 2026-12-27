import { mintEdgeReceiptId } from '@orca-cloud/push-contract/edge-host-slot'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import type { PushNotification, PushSendResult } from '@orca-cloud/push-contract/send-messages'
import { dismissalKey, shortHash, type ShardChange, type ShardState } from './shard-state'

// Far above any real burst, and a small part of what a shard can hold.
export const MAX_QUEUED_PER_HOST = 3000

export type AcceptInput = {
  host: string
  registrationId: string
  notification: PushNotification
  hint?: string | undefined
  now: number
  order: number
  // Alerts a provider may already have; a dismissal follows those instead of removing them.
  isSending: (id: string) => boolean
}

// Decides one alert for one phone and applies it to memory, with the same answers as the gateway's
// push-queue-accept.ts. The caller must commit `record`ed changes before it answers or sends.
export function acceptAlert(
  state: ShardState,
  input: AcceptInput,
  record: (change: ShardChange) => void
): PushSendResult {
  const { host, registrationId, notification, hint, now } = input
  const kind = notification.kind ?? 'alert'
  const key = shortHash([host, kind, notification.notificationEpoch, notification.notificationSeq])
  const { sound: _sound, kind: _kind, ...content } = notification
  const print = shortHash({ kind, ...content })
  const saved = state.events.get(key)
  const refused = { registrationId, status: 'error' } as const
  if (saved && saved.print !== print) {
    return refused
  }
  const expiresAt =
    saved?.expiresAt ??
    Math.min(notification.expiresAt ?? Infinity, now + PUSH_LIMITS.notificationTtlSeconds * 1000)
  if (expiresAt <= now) {
    return refused
  }
  if (!saved) {
    if (state.recentEvents(host, kind, now) >= PUSH_LIMITS.hostEventsPerWindow) {
      return { registrationId, status: 'rate_limited' }
    }
    record({ t: 'event', event: { key, host, kind, print, at: now, expiresAt, recipients: [] } })
  }
  const place = saved?.recipients.indexOf(registrationId) ?? -1
  const received = place === -1 ? undefined : saved?.recipients[place + 1]
  if (received !== undefined) {
    return {
      registrationId,
      status: 'queued',
      ...(hint === 'request' && received && { receiptId: received })
    }
  }
  if (state.isDismissed(host, notification)) {
    return { registrationId, status: 'queued' }
  }
  if (state.queuedFrom(host) >= MAX_QUEUED_PER_HOST) {
    return { registrationId, status: 'rate_limited' }
  }
  if (kind === 'dismiss') {
    dismissQueued(state, input, record)
  }
  const receipt =
    kind === 'alert' && notification.source === 'agent-task-complete' ? hint : undefined
  const id = mintEdgeReceiptId(host)
  const receiptId = receipt === 'request' ? id : ''
  record({ t: 'recipient', key, registrationId, receiptId })
  record({
    t: 'queue',
    alert: {
      id,
      host,
      registrationId,
      notification,
      ...(receipt && { receipt }),
      at: now,
      order: input.order,
      dueAt: now,
      expiresAt,
      attempts: 0
    }
  })
  return { registrationId, status: 'queued', ...(receiptId && { receiptId }) }
}

function dismissQueued(
  state: ShardState,
  { host, registrationId, notification, now, isSending }: AcceptInput,
  record: (change: ShardChange) => void
): void {
  const { notificationId, notificationEpoch: epoch, notificationSeq: seq } = notification
  if (!notificationId) {
    return
  }
  record({
    t: 'dismissal',
    dismissal: { key: dismissalKey(host, epoch, notificationId), seq, at: now }
  })
  for (const queued of state.queuedFor(registrationId)) {
    if (
      queued.host === host &&
      queued.notification.kind !== 'dismiss' &&
      queued.notification.notificationId === notificationId &&
      queued.notification.notificationEpoch === epoch &&
      queued.notification.notificationSeq <= seq &&
      !isSending(queued.id)
    ) {
      record({ t: 'done', id: queued.id })
    }
  }
}
