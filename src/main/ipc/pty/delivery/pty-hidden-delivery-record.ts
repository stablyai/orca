import type { PtyEscapeBoundary } from './pty-escape-boundary'
import type { RetainedHiddenPtyTail } from './pty-hidden-delivery-tail'

export type HiddenPtyDropLatch = {
  state: 'unrevealed' | 'awaiting-paint'
  episode: number
  /** Every drop of an unrevealed episode sits in its retained tail, so the renderer has not been told yet. */
  markerWithheld?: true
  droppedInlineImage?: true
}

/** One PTY's hidden delivery. No record means the same as one with every field at its start value. */
export type HiddenDeliveryRecord = {
  hidden: boolean
  /** Runtime spawns have no view to re-mark them after reload; kept until visible mount or teardown. */
  runtimeOwned: boolean
  /** A pane's own hidden claim outranks its visible report; only its release may reveal the PTY. */
  claimedByPane: boolean
  retainsGraphics: boolean
  /** Only still-mounted panes can replay a delta; parked watchers cannot and must not hold tail budget. */
  retainsTail: boolean
  /** Sidecar consumers need live bytes even without a visible terminal view. */
  hasInterest: boolean
  /** Hidden bytes never reach the renderer, so its agent-exit watch learns about output only from this throttled notice. */
  lastActivityNoticeAt: number | undefined
  /** A visible report already sent this episode's 'unhide'; the pane's follow-up release must not resend it mid-restore. */
  visibleReportUnhideEpisode: number | undefined
  /** Kept until painted-restore ACK or teardown; reveal markers may reach no handler. */
  dropLatch: HiddenPtyDropLatch | undefined
  tail: RetainedHiddenPtyTail | undefined
  escapeBoundary: PtyEscapeBoundary
}

export const hiddenDeliveryRecords = new Map<string, HiddenDeliveryRecord>()

export function ensureHiddenDeliveryRecord(id: string): HiddenDeliveryRecord {
  let record = hiddenDeliveryRecords.get(id)
  if (!record) {
    record = {
      hidden: false,
      runtimeOwned: false,
      claimedByPane: false,
      retainsGraphics: false,
      retainsTail: false,
      hasInterest: false,
      lastActivityNoticeAt: undefined,
      visibleReportUnhideEpisode: undefined,
      dropLatch: undefined,
      tail: undefined,
      escapeBoundary: ''
    }
    hiddenDeliveryRecords.set(id, record)
  }
  return record
}

/** A late report can name a PTY that already ended, so a record that says nothing must not stay. */
export function releaseIdleHiddenDeliveryRecord(id: string, record: HiddenDeliveryRecord): void {
  if (
    !record.hidden &&
    !record.runtimeOwned &&
    !record.claimedByPane &&
    !record.retainsGraphics &&
    !record.retainsTail &&
    !record.hasInterest &&
    record.lastActivityNoticeAt === undefined &&
    record.visibleReportUnhideEpisode === undefined &&
    !record.dropLatch &&
    !record.tail &&
    record.escapeBoundary === ''
  ) {
    hiddenDeliveryRecords.delete(id)
  }
}
