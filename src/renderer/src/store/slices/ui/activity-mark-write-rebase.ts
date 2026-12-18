// A desktop window's Activity marks over the host's: the host applies every device's per-key change (and evicts
// past its cap), so hydration keeps only this window's own edits per key instead of its whole local record.
import {
  ACTIVITY_MARK_FIELDS,
  type ActivityMarkField,
  type ActivityMarkPatch,
  type ActivityMarks
} from '../../../../../shared/agent-status/activity-marks/activity-mark-patch'

type MarkRecord = Readonly<Record<string, number>>

/** Keys of mark patches sent and not yet answered, counted per send. */
const inFlightKeys = new Map<string, number>()

const inFlightId = (field: ActivityMarkField, key: string): string => `${field}\u0000${key}`

/** Holds the patch's keys as this window's until the send settles; returns the release. */
export function noteActivityMarkPatchInFlight(patch: ActivityMarkPatch): () => void {
  const ids: string[] = []
  for (const field of ACTIVITY_MARK_FIELDS) {
    for (const key of Object.keys(patch[field] ?? {})) {
      const id = inFlightId(field, key)
      ids.push(id)
      inFlightKeys.set(id, (inFlightKeys.get(id) ?? 0) + 1)
    }
  }
  return () => {
    for (const id of ids) {
      const count = inFlightKeys.get(id) ?? 0
      if (count <= 1) {
        inFlightKeys.delete(id)
      } else {
        inFlightKeys.set(id, count - 1)
      }
    }
  }
}

/**
 * `incoming` with this window's edits on top: keys `local` changed since `base`, and `held` keys (a send still in
 * flight, so a flip back to the base value still wins). Every other key takes the incoming value or absence.
 */
export function rebaseActivityMarkRecord(
  base: MarkRecord,
  local: MarkRecord,
  incoming: MarkRecord,
  held: Iterable<string> = []
): MarkRecord {
  let next: Record<string, number> | null = null
  const keep = (key: string): void => {
    const value = local[key]
    if (value === undefined ? !Object.hasOwn(incoming, key) : incoming[key] === value) {
      return
    }
    next ??= { ...incoming }
    if (value === undefined) {
      delete next[key]
    } else {
      next[key] = value
    }
  }
  if (base !== local) {
    for (const key of Object.keys(local)) {
      if (local[key] !== base[key]) {
        keep(key)
      }
    }
    for (const key of Object.keys(base)) {
      if (!Object.hasOwn(local, key)) {
        keep(key)
      }
    }
  }
  for (const key of held) {
    keep(key)
  }
  return next ?? incoming
}

/** The window's three mark records rebased onto the host's, for hydration. */
export function rebaseWindowActivityMarks(
  local: ActivityMarks,
  base: ActivityMarks,
  incoming: ActivityMarks
): ActivityMarks {
  const held = new Map<ActivityMarkField, string[]>()
  for (const id of inFlightKeys.keys()) {
    const split = id.indexOf('\u0000')
    const field = ACTIVITY_MARK_FIELDS.find((candidate) => candidate === id.slice(0, split))
    if (field) {
      const keys = held.get(field) ?? []
      keys.push(id.slice(split + 1))
      held.set(field, keys)
    }
  }
  const rebased: ActivityMarks = {
    acknowledgedAgentsByPaneKey: incoming.acknowledgedAgentsByPaneKey,
    activityClearedAtByPaneKey: incoming.activityClearedAtByPaneKey,
    manuallyUnreadTurnsByPaneKey: incoming.manuallyUnreadTurnsByPaneKey
  }
  for (const field of ACTIVITY_MARK_FIELDS) {
    rebased[field] = rebaseActivityMarkRecord(
      base[field],
      local[field],
      incoming[field],
      held.get(field)
    )
  }
  return rebased
}

/** Set by activity-mark-host-sync (which needs the store, so isn't imported here): a web read still queued for its host. */
let isWebReadQueued: ((paneKey: string) => boolean) | null = null

export function provideQueuedWebReadCheck(check: ((paneKey: string) => boolean) | null): void {
  isWebReadQueued = check
}

/**
 * A web client's reads over its host's: one still queued or on its way to the host stays, so a host snapshot
 * from before it landed can't drop it (and turn it into a deletion sent back).
 */
export function rebaseWebReadMarks(
  local: Readonly<Record<string, number>>,
  base: Readonly<Record<string, number>>,
  incoming: Readonly<Record<string, number>>
): Readonly<Record<string, number>> {
  const check = isWebReadQueued
  const held = check
    ? [...new Set([...Object.keys(local), ...Object.keys(base)])].filter(check)
    : []
  return rebaseActivityMarkRecord(base, local, incoming, held)
}
