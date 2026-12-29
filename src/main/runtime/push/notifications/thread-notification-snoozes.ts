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
function validRow(row: ThreadNotificationSnooze | undefined): row is ThreadNotificationSnooze {
  return (
    !!row &&
    typeof row === 'object' &&
    Number.isFinite(row.until) &&
    (row.retainUntil === undefined || Number.isFinite(row.retainUntil)) &&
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

// A final write with a relative duration can still be in transit at expiry.
const REPLAY_GRACE_MS = 5 * 60_000

function revisionDeadline(row: ThreadNotificationSnooze): number {
  return Math.max(row.until, row.retainUntil ?? 0)
}

function retainedRows(rows: ReturnType<typeof read>, now: number) {
  const kept = new Map<string, ThreadNotificationSnooze>()
  for (const [pane, row] of Object.entries(rows ?? {})) {
    if (!validRow(row)) {
      continue
    }
    const until = revisionDeadline(row)
    if (row.until > now) {
      kept.set(pane, row)
    } else if (until + REPLAY_GRACE_MS > now) {
      kept.set(pane, { revision: row.revision, until, cleared: true })
    }
  }
  return kept
}

export function setThreadNotificationSnooze(
  store: Store,
  { paneKey, revision, snooze, clearForMs = 0 }: SetThreadSnoozeRequest
): boolean {
  if (!store.updateUI) {
    return false
  }
  const now = Date.now()
  const next = retainedRows(read(store), now)
  const prior = next.get(paneKey)
  if (prior && (prior.revision > revision || (prior.revision === revision && 'cleared' in prior))) {
    return false
  }
  const retainUntil = prior ? revisionDeadline(prior) : 0
  if (snooze) {
    const { remainingMs, ...identity } = snooze
    // The same revision can learn prompt IDs, but cannot extend the mute.
    const until = prior?.revision === revision ? prior.until : now + remainingMs
    next.set(paneKey, { ...identity, revision, until, ...(retainUntil > until && { retainUntil }) })
  } else {
    // Wake can arrive first if the initial write timed out on a different connection.
    next.set(paneKey, {
      cleared: true,
      until: Math.max(retainUntil, now + clearForMs),
      revision
    })
  }
  store.updateUI({ threadNotificationSnoozes: Object.fromEntries(next) })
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
      if (!validRow(lead) || lead.until <= now || 'cleared' in lead) {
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
  if (!validRow(snooze) || snooze.until <= now || 'cleared' in snooze) {
    return false
  }
  if (isQuietThreadFinish(snooze, news)) {
    return true
  }
  setThreadNotificationSnooze(store, { paneKey, revision: snooze.revision, snooze: null })
  return false
}
