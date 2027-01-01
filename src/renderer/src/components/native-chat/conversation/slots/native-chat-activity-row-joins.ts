// Where the desktop window draws one-line rows close (`nativeChatActivityEdges` says which rows are
// ones): two that meet sit 6 px apart, wherever a slot or turn boundary falls between them. A turn's
// opened pull request line counts as one too. Anything else (a bubble, the agent's words, a turn's
// bar or diff) keeps the full row gap. A slot that meets the one-line row above is born pulled up
// into the row gap, so its estimate is right from the first draw.
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  nativeChatActivityEdges,
  type NativeChatActivityEdges
} from '#shared/native-chat/transcript/events/native-chat-activity-rows'
import {
  NATIVE_CHAT_ROW_GAP_PX,
  nativeChatMetricsDrawProse,
  nativeChatMetricsEndOnWork,
  nativeChatRowContentMetrics,
  type NativeChatRowTypography
} from '../../viewport/virtualization/native-chat-row-height-estimate'
import { nativeChatRowRendersProse } from '#shared/native-chat/transcript/folding/native-chat-trailing-run'
import type { NativeChatTimedRow } from './native-chat-timed-rows'
import {
  createNativeChatPrependZoneCursor,
  type NativeChatPaintedCut
} from './native-chat-transcript-input'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'

/** The space between two one-line rows that meet, as `gap-1.5` draws it. */
export const NATIVE_CHAT_ACTIVITY_ROW_GAP_PX = 6

const NO_EDGES: NativeChatActivityEdges = { top: false, bottom: false }

/** Whether the slot's first and last drawn things are one-line activity rows. */
function activityEdges(slot: NativeChatTranscriptSlot | undefined): NativeChatActivityEdges {
  if (
    slot?.kind !== 'message' ||
    !slot.drawsMessage ||
    slot.folded ||
    slot.webhookSetupCard ||
    slot.receipt !== undefined ||
    slot.workRun !== undefined
  ) {
    return NO_EDGES
  }
  const members = slot.itemNotes ?? slot.updates ?? [slot.message]
  const edges = {
    top: nativeChatActivityEdges(members[0]!).top,
    bottom: nativeChatActivityEdges(members.at(-1)!).bottom
  }
  const bar = slot.status !== undefined
  return {
    top: edges.top && !(bar && slot.statusAbove),
    // The opened pull request line is drawn last, under the bar and diff.
    bottom:
      slot.openedPullRequests !== undefined ||
      (edges.bottom && !(bar && !slot.statusAbove) && slot.turnDiff === undefined)
  }
}

/** Whether the slot's last drawn part is its turn bar, whose own join (`barJoinsBelow`) sets the
 *  gap under it: a bar under its row, or one above a row that draws nothing else. */
export function nativeChatSlotEndsOnBar(slot: NativeChatMessageSlot): boolean {
  return (
    slot.status !== undefined &&
    (slot.statusAbove !== true || !slot.drawsMessage) &&
    slot.turnDiff === undefined &&
    slot.openedPullRequests === undefined
  )
}

/** Whether, in an open turn, the slot ends on work right above a reply's words: one block ends there. */
function endsWorkAboveReply(
  slot: NativeChatMessageSlot,
  next: NativeChatMessageSlot,
  typography: NativeChatRowTypography | undefined
): boolean {
  return (
    slot.drawsMessage &&
    slot.receipt === undefined &&
    // A bar above the work leaves it ending on the work; one under the message ends it on the bar.
    (slot.status === undefined || slot.statusAbove === true) &&
    slot.turnDiff === undefined &&
    slot.openedPullRequests === undefined &&
    nativeChatMetricsEndOnWork(nativeChatRowContentMetrics(slot.message, typography)) &&
    nativeChatMetricsDrawProse(nativeChatRowContentMetrics(next.message, typography))
  )
}

// The marker draws no slot. Keep the full gap after the reply it closes.
export function markNativeChatReplyBlockEnd(
  slot: NativeChatTranscriptSlot | undefined,
  turnKey: string | undefined
): void {
  if (
    slot?.kind === 'message' &&
    slot.turnKey === turnKey &&
    slot.drawsMessage &&
    slot.message.role === 'assistant' &&
    nativeChatRowRendersProse(slot.message)
  ) {
    slot.endsBlock = true
  }
}

/** Marks each drawn turn row followed by another assistant/reasoning step in the same turn
 *  (`continuesTurn`), and of those the ones that still end a block (`endsBlock`): the person's
 *  prompt, a row ending on its bar, and in an open turn (`turnIsOpen`) the work right above its reply. */
export function markNativeChatTurnContinuations(
  slots: readonly NativeChatTranscriptSlot[],
  turnIsOpen: (turnKey: string) => boolean,
  typography: NativeChatRowTypography | undefined
): void {
  for (let index = 0; index < slots.length - 1; index += 1) {
    const slot = slots[index]!
    const next = slots[index + 1]!
    if (
      slot.kind === 'message' &&
      next.kind === 'message' &&
      slot.turnKey !== undefined &&
      next.turnKey === slot.turnKey &&
      // The agent's own next step, or its item row right under work; not a notice or task row that trails its answer.
      (next.message.role === 'assistant' ||
        next.message.role === 'reasoning' ||
        (next.message.botItemNote !== undefined &&
          nativeChatMetricsEndOnWork(nativeChatRowContentMetrics(slot.message, typography)))) &&
      next.drawsMessage
    ) {
      const endsBlock =
        slot.endsBlock === true ||
        slot.message.role === 'user' ||
        nativeChatSlotEndsOnBar(slot) ||
        (turnIsOpen(slot.turnKey) && endsWorkAboveReply(slot, next, typography))
      if (next.leaving === 'row' && slot.leaving !== 'row') {
        // The row that stays keeps its place when the fading one goes, so that one holds the join.
        next.joinsStaying = !endsBlock
        continue
      }
      slot.continuesTurn = true
      if (next.message.botItemNote !== undefined) {
        slot.continuesIntoItem = true
      }
      if (endsBlock) {
        slot.endsBlock = true
      }
    }
  }
}

function slotEdgePosition(
  slot: NativeChatMessageSlot,
  edge: 'top' | 'bottom'
): NativeChatMessage['journalPosition'] {
  const members = slot.itemNotes ?? slot.updates
  const message = members ? (edge === 'top' ? members[0]! : members.at(-1)!) : slot.message
  return edge === 'top'
    ? (message.mergedEvents?.at(-1) ?? message).journalPosition
    : message.journalPosition
}

/** Marks each slot that opens on an activity row right below another (`followsActivity`). */
export function markNativeChatActivityJoins(
  slots: readonly NativeChatTranscriptSlot[],
  typography: NativeChatRowTypography | undefined,
  paintedCut?: NativeChatPaintedCut
): void {
  const pulledUp =
    (NATIVE_CHAT_ROW_GAP_PX - NATIVE_CHAT_ACTIVITY_ROW_GAP_PX) * (typography?.spacingScale ?? 1)
  let prependZone: ReturnType<typeof createNativeChatPrependZoneCursor>
  let previous: NativeChatMessageSlot | undefined
  let previousZone: number | undefined
  for (const slot of slots) {
    const edges = activityEdges(slot)
    let currZone: number | undefined
    if (slot.kind === 'message' && previous && edges.top) {
      let crosses = false
      if (paintedCut?.frozenFoldBoundaries) {
        prependZone ??= createNativeChatPrependZoneCursor(paintedCut)
        const prevZone = previousZone ?? prependZone!(slotEdgePosition(previous, 'bottom'))
        currZone = prevZone === undefined ? undefined : prependZone!(slotEdgePosition(slot, 'top'))
        crosses = prevZone !== undefined && currZone !== undefined && prevZone !== currZone
      }
      if (!crosses) {
        slot.followsActivity = true
        slot.estimatedHeight -= pulledUp
      }
    }
    if (slot.kind === 'message' && edges.bottom) {
      previous = slot
      previousZone =
        !slot.itemNotes && !slot.updates && !slot.message.mergedEvents?.length
          ? currZone
          : undefined
    } else {
      previous = undefined
      previousZone = undefined
    }
  }
}

/**
 * Whether a slot that opens on an activity row draws pulled up against the one above. Only when row
 * meets row: a timed row drawn under the slot before (an approval card) or the "New" marker on
 * this row keeps the whole row gap.
 */
export function nativeChatSlotJoinsActivityAbove({
  slot,
  previous,
  timedRowsAfter,
  markerKey
}: {
  slot: NativeChatTranscriptSlot
  previous: NativeChatTranscriptSlot | undefined
  timedRowsAfter: ReadonlyMap<string, readonly NativeChatTimedRow[]> | undefined
  markerKey: string | undefined
}): boolean {
  if (slot.kind !== 'message' || slot.followsActivity !== true) {
    return false
  }
  if (previous?.kind !== 'message') {
    return false
  }
  // The "New" line draws above its own row only, so the row below that one still joins it.
  if (markerKey === slot.message.id) {
    return false
  }
  return !(previous.itemNotes ?? previous.updates ?? [previous.message]).some(
    (member) => (timedRowsAfter?.get(member.id)?.length ?? 0) > 0
  )
}
