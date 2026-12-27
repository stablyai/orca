import type { MobileNotificationEvent } from './runtime-mobile-notification-controller'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { DeliveredNotificationIdentity } from '../../../../shared/notifications/mobile-notification-identity'
import type { KeyedJsonRow } from '../../../sqlite/row-cache/keyed-json-row-cache'
import {
  isAgentSessionQuestionAttentionKey,
  isStructuredAttentionOrigin,
  type StructuredAttentionOrigin
} from '../../../../shared/agent-session/view/agent-session-attention'

export type DeliveredNotificationRecord = DeliveredNotificationIdentity & {
  structuredOrigin?: StructuredAttentionOrigin
  worktreeId?: string
  paneKey?: string
  workspaceExecutionHostId?: ExecutionHostId | null
  executionHost?: `runtime:${string}`
}
export type DismissalRecordEntry = DeliveredNotificationRecord & {
  dismissedThrough: number
  expiresAt: number
}
export type DismissalEvent = MobileNotificationEvent & {
  notificationEpoch: string
  notificationSeq: number
}
type RecordEntry = DismissalRecordEntry

export const DISMISSAL_LIMIT = 4096
const RETENTION_MS = 7 * 86400_000

/** The history after `event` at `now`: expired records drop, the newest LIMIT remain. */
export function applyDismissalEvent(
  entries: readonly RecordEntry[],
  event: DismissalEvent & { notificationId: string },
  now: number
): RecordEntry[] {
  const same = (entry: RecordEntry) =>
    entry.notificationId === event.notificationId &&
    entry.notificationEpoch === event.notificationEpoch
  if (event.type === 'notification') {
    let first: RecordEntry | undefined
    const next: RecordEntry[] = []
    for (const entry of entries) {
      if (entry.expiresAt > now) {
        if (same(entry)) {
          first ??= entry
        } else {
          next.push(entry)
        }
      }
    }
    next.push({
      notificationId: event.notificationId,
      notificationEpoch: event.notificationEpoch,
      notificationSeq: event.notificationSeq,
      ...(event.workspaceExecutionHostId !== undefined
        ? { workspaceExecutionHostId: event.workspaceExecutionHostId }
        : {}),
      ...(event.worktreeId ? { worktreeId: event.worktreeId } : {}),
      ...(event.paneKey ? { paneKey: event.paneKey } : {}),
      ...(event.executionHost ? { executionHost: event.executionHost } : {}),
      ...(event.structuredOrigin ? { structuredOrigin: event.structuredOrigin } : {}),
      dismissedThrough: first?.dismissedThrough ?? -1,
      expiresAt: now + RETENTION_MS
    })
    return retainDismissalEntries(next)
  }
  const kept = entries.filter((entry) => entry.expiresAt > now)
  let next: RecordEntry[]
  if (event.dismissedDelivery) {
    const target = event.dismissedDelivery
    next = kept.map((entry) =>
      entry.notificationId === target.notificationId &&
      entry.notificationEpoch === target.notificationEpoch
        ? {
            ...entry,
            dismissedThrough: Math.max(entry.dismissedThrough, target.notificationSeq),
            expiresAt: now + RETENTION_MS
          }
        : entry
    )
  } else {
    next = kept
      .filter((entry) => !same(entry))
      .map((entry) =>
        entry.notificationId === event.notificationId
          ? { ...entry, dismissedThrough: entry.notificationSeq, expiresAt: now + RETENTION_MS }
          : entry
      )
    next.push({
      notificationId: event.notificationId,
      notificationEpoch: event.notificationEpoch,
      notificationSeq: event.notificationSeq,
      dismissedThrough: event.notificationSeq,
      expiresAt: now + RETENTION_MS
    })
  }
  return retainDismissalEntries(next)
}

/** New question traffic yields capacity to the pre-existing dismissal history. */
export function retainDismissalEntries<T extends { notificationId: string }>(entries: T[]): T[] {
  let overflow = entries.length - DISMISSAL_LIMIT
  if (overflow <= 0) {
    return entries
  }
  return entries
    .filter((entry) => {
      if (overflow > 0 && isAgentSessionQuestionAttentionKey(entry.notificationId)) {
        overflow--
        return false
      }
      return true
    })
    .slice(-DISMISSAL_LIMIT)
}

export function dismissalEntryKey(
  entry: Pick<RecordEntry, 'notificationId' | 'notificationEpoch'>
): string {
  return `${entry.notificationId}\u0000${entry.notificationEpoch}`
}

/** Records from a stored row or an older build's file; unusable ones are dropped. */
export function readDismissalEntries(values: readonly unknown[]): RecordEntry[] {
  return retainDismissalEntries(values.flatMap(readEntry))
}

export function readDismissalEntry(value: unknown): RecordEntry | null {
  return readEntry(value)[0] ?? null
}

/** Rows keyed by delivery identity; a repeated identity keeps its last position. */
export function dismissalRows(entries: readonly RecordEntry[]): KeyedJsonRow[] {
  const rows = new Map<string, KeyedJsonRow>()
  for (const entry of entries) {
    const key = dismissalEntryKey(entry)
    rows.delete(key)
    rows.set(key, { key, json: JSON.stringify(entry) })
  }
  return [...rows.values()]
}

// Legacy histories can contain duplicates or ambiguous composite keys.
export function hasDistinctDeliveryKeys(entries: readonly RecordEntry[]): boolean {
  const epochs = new Map<string, Set<string>>()
  for (const { notificationId, notificationEpoch } of entries) {
    if (notificationId.includes('\u0000') || notificationEpoch.includes('\u0000')) {
      return false
    }
    let ids = epochs.get(notificationEpoch)
    if (!ids) {
      ids = new Set()
      epochs.set(notificationEpoch, ids)
    }
    if (ids.has(notificationId)) {
      return false
    }
    ids.add(notificationId)
  }
  return true
}

// A delivery keeps earlier records in order, removes any expired or evicted rows and appends one.
export function collectDeliveryDiff(
  previous: readonly RecordEntry[],
  next: readonly RecordEntry[],
  tail: RecordEntry
) {
  const key = dismissalEntryKey(tail)
  const dirtyKeys = [key]
  let reinsert = true
  if (next.length <= previous.length) {
    let kept = 0
    for (const entry of previous) {
      if (entry === next[kept]) {
        kept++
      } else if (
        entry.notificationId === tail.notificationId &&
        entry.notificationEpoch === tail.notificationEpoch
      ) {
        reinsert = kept < next.length - 1
      } else {
        dirtyKeys.push(dismissalEntryKey(entry))
      }
    }
  }
  return { dirtyKeys, reinsertedKeys: reinsert ? [key] : [] }
}

export function collectDismissalEntryDiff(
  previous: readonly RecordEntry[],
  next: readonly RecordEntry[]
): { dirtyKeys: string[]; reinsertedKeys: string[] } {
  const prevIndexByKey = new Map<string, number>()
  // Within one epoch the composite keys all have the same suffix.
  const epoch = previous[0]?.notificationEpoch ?? next[0]?.notificationEpoch
  const sameEpoch = (row: RecordEntry) => row.notificationEpoch === epoch
  const oneEpoch = previous.every(sameEpoch) && next.every(sameEpoch)
  for (let i = 0; i < previous.length; i += 1) {
    const entry = previous[i]!
    const key = oneEpoch ? entry.notificationId : dismissalEntryKey(entry)
    prevIndexByKey.set(key, i)
  }
  const retained = new Uint8Array(previous.length)
  const dirtyKeys: string[] = []
  const reinsertedKeys: string[] = []
  let maxPrevIndex = -1
  for (const entry of next) {
    const lookup = oneEpoch ? entry.notificationId : dismissalEntryKey(entry)
    const prevIdx = prevIndexByKey.get(lookup)
    if (prevIdx !== undefined) {
      retained[prevIdx] = 1
    }
    const movedToTail = prevIdx !== undefined && prevIdx < maxPrevIndex
    if (prevIdx !== undefined && prevIdx > maxPrevIndex) {
      maxPrevIndex = prevIdx
    }
    if (prevIdx === undefined || previous[prevIdx] !== entry || movedToTail) {
      const key = oneEpoch ? dismissalEntryKey(entry) : lookup
      dirtyKeys.push(key)
      if (movedToTail || prevIdx === undefined) {
        reinsertedKeys.push(key)
      }
    }
  }
  prevIndexByKey.forEach((position, key) => {
    if (!retained[position]) {
      dirtyKeys.push(oneEpoch ? dismissalEntryKey(previous[position]!) : key)
    }
  })
  return { dirtyKeys, reinsertedKeys }
}

export function isLiveDismissalEntry(entry: RecordEntry, now: number): boolean {
  return entry.expiresAt > now && entry.dismissedThrough < entry.notificationSeq
}

export function toDeliveredNotificationRecord({
  notificationId,
  notificationEpoch,
  notificationSeq,
  structuredOrigin,
  workspaceExecutionHostId,
  worktreeId,
  paneKey,
  executionHost
}: RecordEntry): DeliveredNotificationRecord {
  return {
    notificationId,
    notificationEpoch,
    notificationSeq,
    ...(structuredOrigin ? { structuredOrigin } : {}),
    ...(worktreeId ? { worktreeId } : {}),
    ...(paneKey ? { paneKey } : {}),
    ...(workspaceExecutionHostId !== undefined ? { workspaceExecutionHostId } : {}),
    ...(executionHost ? { executionHost } : {})
  }
}

/** Keep records with unknown future origin kinds, degrading only their origin to none. */
function readEntry(value: unknown): RecordEntry[] {
  if (!isEntry(value)) {
    return []
  }
  const { structuredOrigin, ...entry } = value
  return [isStructuredAttentionOrigin(structuredOrigin) ? { ...entry, structuredOrigin } : entry]
}

function isEntry(
  value: unknown
): value is Omit<RecordEntry, 'structuredOrigin'> & { structuredOrigin?: unknown } {
  if (!value || typeof value !== 'object') {
    return false
  }
  const item = value as RecordEntry
  return (
    typeof item.notificationId === 'string' &&
    item.notificationId.length > 0 &&
    typeof item.notificationEpoch === 'string' &&
    item.notificationEpoch.length > 0 &&
    Number.isSafeInteger(item.notificationSeq) &&
    item.notificationSeq >= 0 &&
    Number.isSafeInteger(item.dismissedThrough) &&
    item.dismissedThrough >= -1 &&
    Number.isFinite(item.expiresAt)
  )
}
