import { mintEdgeReceiptId } from '@orca-cloud/push-contract/edge-host-slot'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import type { PushNotification, PushSendResult } from '@orca-cloud/push-contract/send-messages'
import { collapseIdFor } from '../../push/src/delivery/push-delivery-message'
import type { SavedIds } from './saved-ids'
import type { ShardChange, ShardState } from './shard-state'

// Far above any real burst, and a small part of what a shard can hold.
export const MAX_QUEUED_PER_HOST = 3000

export type AcceptInput = {
  ids: SavedIds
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
  const { ids, host, registrationId, notification, hint, now } = input
  const kind = notification.kind ?? 'alert'
  const key = ids.hash([host, kind, notification.notificationEpoch, notification.notificationSeq])
  // Saved, so it leaves out the text, even though the hash is keyed.
  const { sound: _sound, kind: _kind, title: _title, body: _body, ...content } = notification
  const print = ids.hash({ kind, ...content })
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
  const { notificationEpoch: epoch, notificationId } = notification
  const dismissal = notificationId && ids.hash([host, epoch, notificationId])
  if (state.isDismissed({ notification, ...(dismissal && { dismissal }) })) {
    return { registrationId, status: 'queued' }
  }
  if (state.queuedFrom(host) >= MAX_QUEUED_PER_HOST) {
    return { registrationId, status: 'rate_limited' }
  }
  if (kind === 'dismiss' && dismissal) {
    dismissQueued(state, input, dismissal, record)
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
      collapseId: collapseIdFor(notification, host),
      ...(dismissal && { dismissal }),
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
  { registrationId, notification, now, isSending }: AcceptInput,
  key: string,
  record: (change: ShardChange) => void
): void {
  const { notificationSeq: seq } = notification
  record({ t: 'dismissal', dismissal: { key, seq, at: now } })
  for (const queued of state.queuedFor(registrationId)) {
    if (
      queued.dismissal === key &&
      queued.notification.kind !== 'dismiss' &&
      queued.notification.notificationSeq <= seq &&
      !isSending(queued.id)
    ) {
      record({ t: 'done', id: queued.id })
    }
  }
}
