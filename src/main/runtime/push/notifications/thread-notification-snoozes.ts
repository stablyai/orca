import {
  isQuietThreadFinish,
  workerPromptMatch,
  type ThreadNotification,
  type ThreadNotificationSnooze
} from '#shared/notifications/thread-snooze'
import type { SetThreadSnoozeRequest } from '#shared/rpc-contract/notifications/notifications-params'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type Store = Pick<RuntimeStore, 'getActivityMarkRecords' | 'getUI' | 'updateUI'>

function read(store: Store) {
  const rows = (store.getActivityMarkRecords?.() ?? store.getUI?.())?.threadNotificationSnoozes
  return rows && typeof rows === 'object' && !Array.isArray(rows) ? rows : undefined
}

function validDigest(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
}

/** A damaged preference must never drop an alert or terminate the notification subscription. */
function currentRow(
  row: ThreadNotificationSnooze | undefined,
  now: number
): row is ThreadNotificationSnooze {
  return (
    !!row &&
    typeof row === 'object' &&
    Number.isFinite(row.until) &&
    row.until > now &&
    Number.isSafeInteger(row.revision) &&
    row.revision > 0 &&
    ('cleared' in row
      ? row.cleared === true
      : typeof row.agent === 'string' &&
        !!row.agent &&
        Number.isFinite(row.sentAt) &&
        (row.promptAt === undefined || Number.isFinite(row.promptAt)) &&
        validDigest(row.promptId) &&
        validDigest(row.promptInteractionId) &&
        (row.requests === undefined || Array.isArray(row.requests)))
  )
}

export function setThreadNotificationSnooze(
  store: Store,
  { paneKey, revision, snooze, clearForMs = 0 }: SetThreadSnoozeRequest
): boolean {
  if (!store.updateUI) {
    return false
  }
  const current = read(store)
  const now = Date.now()
  const existing = current?.[paneKey]
  const prior = currentRow(existing, now) ? existing : undefined
  if (
    (!snooze && !prior && !clearForMs) ||
    (prior && (prior.revision > revision || ('cleared' in prior && prior.revision >= revision)))
  ) {
    return false
  }
  const next = Object.fromEntries(
    Object.entries(current ?? {}).filter(([, item]) => currentRow(item, now))
  )
  if (snooze) {
    const { remainingMs, ...identity } = snooze
    next[paneKey] = { ...identity, revision, until: now + remainingMs }
  } else {
    // Wake can arrive first if the initial write timed out on a different connection.
    next[paneKey] = {
      cleared: true,
      until: Math.max(prior?.until ?? 0, now + clearForMs),
      revision
    }
  }
  store.updateUI({ threadNotificationSnoozes: next })
  return true
}

/** The execution host can keep sending phone alerts after the desktop disconnects. */
export function isPhoneFinishSnoozed(
  store: Store,
  paneKey: string,
  news: ThreadNotification
): boolean {
  const rows = read(store)
  const now = Date.now()
  if (rows && news.dispatch && news.requests?.length) {
    for (const [key, lead] of Object.entries(rows)) {
      if (!currentRow(lead, now) || 'cleared' in lead) {
        continue
      }
      const match = workerPromptMatch(lead.workerPrompts, paneKey, news)
      if (match === 'same') {
        return true
      }
      if (match === 'new') {
        setThreadNotificationSnooze(store, { paneKey: key, revision: lead.revision, snooze: null })
      }
    }
  }
  const snooze = rows?.[paneKey]
  if (!currentRow(snooze, now) || 'cleared' in snooze) {
    return false
  }
  if (isQuietThreadFinish(snooze, news)) {
    return true
  }
  setThreadNotificationSnooze(store, { paneKey, revision: snooze.revision, snooze: null })
  return false
}
