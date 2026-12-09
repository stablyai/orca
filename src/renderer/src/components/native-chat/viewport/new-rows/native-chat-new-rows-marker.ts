// Mark the first row that arrived or kept growing while the reader was away.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { stageBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'
import { useWindowActive } from '@/lib/window-activity/use-window-active'
import { compareAgentJournalPositions } from '../../../../../../shared/agent-session/journal/agent-session-journal-position'
import type { AgentJournalPosition } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { useAppStore } from '@/store'
import { nativeChatMarksNewMessages } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import {
  nativeChatSlotIndexOf,
  nativeChatSlotKey
} from '../../conversation/slots/native-chat-transcript-slot-selection'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from '../../conversation/slots/native-chat-transcript-slots'

/** Use journal positions for conversation rows, including folded-turn bars; terminal-backed rows have none and remain unmarked. */
export function nativeChatSlotJournalPosition(
  slot: NativeChatTranscriptSlot
): AgentJournalPosition | undefined {
  if (slot.kind !== 'message' || !(slot.drawsMessage || slot.statusAbove)) {
    return undefined
  }
  // Item notes are as new as the newest note in them, folded ones included.
  let newest = slot.message.journalPosition
  for (const note of slot.itemNotes ?? slot.updates ?? []) {
    const at = note.botItemNote?.position ?? note.journalPosition
    if (at && (!newest || compareAgentJournalPositions(at, newest) > 0)) {
      newest = at
    }
  }
  return newest
}

/** Before every row the journal places: what the reader has read to when no row precedes. */
const BEFORE_EVERY_ROW: AgentJournalPosition = { sequence: -1, index: 0 }

/** Where a reader who looks away now has read to, and the reply the agent is still writing. */
type NativeChatLeftAt = {
  /** The newest row there was, as a position: that row may have folded away by the return. */
  position: AgentJournalPosition
  /** A growing reply counts as missed from the position immediately before it. */
  writing: { key: string; size: number; before: AgentJournalPosition } | null
}

function rowSize(slot: NativeChatTranscriptSlot): number {
  return slot.kind === 'message'
    ? JSON.stringify((slot.workRun ?? [slot.message]).map((message) => message.blocks)).length
    : 0
}

function newestRowPosition(
  slots: readonly NativeChatTranscriptSlot[],
  limit?: AgentJournalPosition
): AgentJournalPosition {
  let newest = BEFORE_EVERY_ROW
  for (const slot of slots) {
    const at = nativeChatSlotJournalPosition(slot)
    if (
      at &&
      (!limit || compareAgentJournalPositions(at, limit) < 0) &&
      compareAgentJournalPositions(at, newest) > 0
    ) {
      newest = at
    }
  }
  return newest
}

function nativeChatLeftAt(
  slots: readonly NativeChatTranscriptSlot[],
  waitingSlots: readonly NativeChatTranscriptSlot[]
): NativeChatLeftAt {
  const all = [...slots, ...waitingSlots]
  // Later user prompts or held sends do not stop the turn’s latest assistant row from growing.
  const writer = slots.findLast(
    (slot) =>
      slot.kind === 'message' &&
      slot.activeTurnIsWorking &&
      slot.message.role !== 'user' &&
      nativeChatSlotJournalPosition(slot) !== undefined
  )
  const at = writer && nativeChatSlotJournalPosition(writer)
  const writing = at
    ? { key: nativeChatSlotKey(writer), size: rowSize(writer), before: newestRowPosition(all, at) }
    : null
  return { position: newestRowPosition(all), writing }
}

/** The first row that came while the reader was away, and the journal stretch it came in. */
export type NativeChatMissedRows = {
  /** The row, not a position: a queued message is placed again when it is handed over. */
  key: string
  /** The row's turn, whose bar stands for the missed rows while the turn is folded. */
  turnKey?: string
  after: AgentJournalPosition
  /** The newest row on the return: what is written after it was watched arriving. */
  through: AgentJournalPosition
}

function isMissedRow(
  slot: NativeChatTranscriptSlot,
  after: AgentJournalPosition,
  through: AgentJournalPosition
): boolean {
  const at = nativeChatSlotJournalPosition(slot)
  return (
    at !== undefined &&
    compareAgentJournalPositions(at, after) > 0 &&
    compareAgentJournalPositions(at, through) <= 0 &&
    (slot.kind !== 'message' || slot.message.role !== 'user' || slot.message.from !== undefined)
  )
}

function nativeChatMissedRows(
  slots: readonly NativeChatTranscriptSlot[],
  { position, writing }: NativeChatLeftAt
): NativeChatMissedRows | null {
  const row = writing && slots.find((slot) => nativeChatSlotKey(slot) === writing.key)
  const after = writing && !(row && rowSize(row) === writing.size) ? writing.before : position
  const through = newestRowPosition(slots)
  const first = slots.find((slot) => isMissedRow(slot, after, through))
  return first ? { key: nativeChatSlotKey(first), turnKey: first.turnKey, after, through } : null
}

export type NativeChatNewRowsMarkerPlacement = {
  /** Key of the row the marker draws in. */
  key: string
  place: 'above-row' | 'above-turn-bar'
}

export type NativeChatNewRowsMarkerState = NativeChatNewRowsMarkerPlacement & {
  /** The reader has just come back: bring the marker into view, once. */
  arriving: boolean
  onArrived: () => void
  /** The reader pressed or typed on the conversation since this arrival committed, rendered yet or not. */
  actedSinceArrival: () => boolean
  onDismiss: () => void
}

/** Place above the first missed row, or its turn bar when the two lines would otherwise touch. */
export function nativeChatNewRowsMarkerPlacement(
  slots: readonly NativeChatTranscriptSlot[],
  missed: NativeChatMissedRows | null,
  expandedTurnKeys: ReadonlySet<string>
): NativeChatNewRowsMarkerPlacement | undefined {
  if (missed === null) {
    return undefined
  }
  const { key, turnKey, after, through } = missed
  // Opening a folded turn draws missed rows above the one marked while it was shut.
  const index = slots.findIndex(
    (slot) => nativeChatSlotKey(slot) === key || isMissedRow(slot, after, through)
  )
  const first = slots[index]
  if (!first) {
    // Folding the turn hid every missed row, so mark the bar they fold behind. Rows gone for
    // other reasons (merged, undrawn) in an open turn leave no mark, as the bar sits above read rows.
    const bar =
      turnKey === undefined || expandedTurnKeys.has(turnKey)
        ? undefined
        : slots.find(
            (slot): slot is NativeChatMessageSlot =>
              slot.kind === 'message' &&
              slot.turnKey === turnKey &&
              slot.turnFolds &&
              slot.status !== undefined
          )
    return bar
      ? { key: nativeChatSlotKey(bar), place: bar.statusAbove ? 'above-row' : 'above-turn-bar' }
      : undefined
  }
  const before = slots[index - 1]
  return before?.kind === 'message' &&
    before.status &&
    !before.statusAbove &&
    !before.turnDiff &&
    !before.openedPullRequests
    ? { key: nativeChatSlotKey(before), place: 'above-turn-bar' }
    : { key: nativeChatSlotKey(first), place: 'above-row' }
}

type Seen = {
  watching: boolean
  /** While the reader is away: where they had read to. */
  left: NativeChatLeftAt | null
  /** Stands until the reader answers. */
  missed: NativeChatMissedRows | null
  arriving: boolean
  /** The reader pressed on the conversation while away: that press is what brought them back. */
  pressedAway: boolean
}

/** The reader looks away: an unanswered marker whose row still stands is kept, as they may be midway through it. */
function leaving(
  seen: Seen,
  slots: readonly NativeChatTranscriptSlot[],
  waitingSlots: readonly NativeChatTranscriptSlot[],
  expandedTurnKeys: ReadonlySet<string>
): Seen {
  const marked =
    nativeChatNewRowsMarkerPlacement([...slots, ...waitingSlots], seen.missed, expandedTurnKeys) !==
    undefined
  return {
    ...seen,
    watching: false,
    left: marked ? null : nativeChatLeftAt(slots, waitingSlots),
    // A reveal still waiting for its frame belongs to the return the reader just left.
    arriving: false,
    pressedAway: false
  }
}

export function useNativeChatNewRowsMarker(
  slots: readonly NativeChatTranscriptSlot[],
  /** Rows held behind the running turn: seen and missed like any other, drawn outside `slots`. */
  waitingSlots: readonly NativeChatTranscriptSlot[],
  /** Open turns: only a shut turn's bar stands for missed rows it hides. */
  expandedTurnKeys: ReadonlySet<string>,
  /** The pane is the one showing, and shows what the host holds now. */
  isShowingLatest: boolean,
  /** This transcript within its chat tab, so a released view keeps where its reader left off. */
  memoryKey?: string
): {
  marker: NativeChatNewRowsMarkerState | undefined
  /** The slot drawing the marker, or -1. */
  index: number
  /** The reader answered the conversation, so nothing in it is news to them. */
  dismiss: () => void
  /** The reader pressed or typed on the conversation: their return keeps their place. */
  readerActed: () => void
} {
  // Off tracks nothing, so nothing is ever marked.
  const enabled = useAppStore((state) => nativeChatMarksNewMessages(state.settings))
  // Why main's report: focus inside a browser pane's webview leaves the document without focus and
  // fires no blur, so the document's own focus would count a reader still in Orca as away.
  const active = useWindowActive(enabled && isShowingLatest)
  const watching = !enabled || active
  const kept = useNativeChatViewMemory<Seen>(
    memoryKey === undefined ? undefined : `new-rows:${memoryKey}`,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const [seenState, setSeen] = useState<Seen>(
    () => kept.saved ?? { watching, left: null, missed: null, arriving: false, pressedAway: false }
  )
  let seen = seenState
  // A transcript key that changes mid-view takes that transcript's own kept place, never this one's.
  const [seenKey, setSeenKey] = useState(memoryKey)
  if (seenKey !== memoryKey) {
    seen = kept.saved ?? { watching, left: null, missed: null, arriving: false, pressedAway: false }
    setSeenKey(memoryKey)
    setSeen(seen)
  }
  const { write: keep } = kept
  // With marking off nothing is tracked, so nothing is kept.
  useEffect(() => keep(enabled ? seen : undefined), [enabled, keep, seen])
  const latest = useRef({ enabled, seen, slots, waitingSlots, expandedTurnKeys, isShowingLatest })
  useLayoutEffect(() => {
    latest.current = { enabled, seen, slots, waitingSlots, expandedTurnKeys, isShowingLatest }
  })
  // Why: a hidden view runs no effects, so where the reader left is kept as it hides, before a release. Layout, so
  // a key change keeps the old transcript's own place: this cleanup runs before `latest` takes the new one.
  useLayoutEffect(
    () => () => {
      const {
        enabled: on,
        seen: held,
        slots: rows,
        waitingSlots: waiting,
        expandedTurnKeys: open
      } = latest.current
      if (on && held.watching) {
        keep(leaving(held, rows, waiting, open))
      }
    },
    [keep]
  )
  if (!enabled) {
    if (!seen.watching || seen.left !== null || seen.missed !== null) {
      setSeen({ watching, left: null, missed: null, arriving: false, pressedAway: false })
    }
  } else if (seen.watching !== watching) {
    const all = [...slots, ...waitingSlots]
    if (watching) {
      const missed = seen.left ? nativeChatMissedRows(all, seen.left) : seen.missed
      // A press that brought the reader back acts on what is under the pointer, so the view stays put.
      const arriving = seen.left !== null && missed !== null && !seen.pressedAway
      setSeen({ watching, left: null, missed, arriving, pressedAway: false })
    } else {
      setSeen(leaving(seen, slots, waitingSlots, expandedTurnKeys))
    }
  }
  const { missed } = seen
  // A streamed text revision places the marker as its base did.
  const laidOut = stageBesideStreamedText(slots)
  const placement = useMemo(
    () => nativeChatNewRowsMarkerPlacement(laidOut, missed, expandedTurnKeys),
    [laidOut, missed, expandedTurnKeys]
  )
  const dismiss = useCallback(() => {
    // Where they left as well: an answer sent before the chat has caught up settles that too.
    setSeen((held) =>
      held.missed === null && held.left === null ? held : { ...held, missed: null, left: null }
    )
  }, [])
  // Why: a press reported by a visual's frame renders at default priority, possibly after the arrival
  // frame, so it is counted as it happens. The count at the arrival is taken in the same task as the
  // commit that shows it, so no press can land between the two.
  const acts = useRef(0)
  const actsAtArrival = useRef(0)
  useLayoutEffect(() => {
    if (seen.arriving) {
      actsAtArrival.current = acts.current
    }
  }, [seen.arriving])
  const actedSinceArrival = useCallback(() => acts.current !== actsAtArrival.current, [])
  const readerActed = useCallback(() => {
    acts.current += 1
    // Read at the press: React may run the updater after the chat has become current.
    const showingLatest = latest.current.isShowingLatest
    setSeen((held) => {
      if (held.watching) {
        return held.arriving ? { ...held, arriving: false } : held
      }
      // Only the window is inactive while the chat shows the latest, so this press brings the window back.
      return held.pressedAway || !showingLatest ? held : { ...held, pressedAway: true }
    })
  }, [])
  const onArrived = useCallback(() => {
    setSeen((held) => (held.arriving ? { ...held, arriving: false } : held))
  }, [])
  const { key, place } = placement ?? {}
  const marker = useMemo(
    () =>
      key && place
        ? { key, place, arriving: seen.arriving, onArrived, onDismiss: dismiss, actedSinceArrival }
        : undefined,
    [key, place, seen.arriving, onArrived, dismiss, actedSinceArrival]
  )
  return { marker, index: nativeChatSlotIndexOf(slots, key), dismiss, readerActed }
}
