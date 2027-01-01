import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import { nativeChatReplyMayEndQuiet } from '#shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { nativeChatReplyUndrawn } from '../../markdown/native-chat-first-drawn'
import type { Translate } from '@/i18n/use-translate'
import {
  noteRevisedInPlace,
  positionsRevisedFrom
} from '#shared/agent-session/view/revised-in-place-lists'
import {
  noteStreamedTextStage,
  stageBesideStreamedText
} from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  buildNativeChatTranscript,
  type NativeChatMessageSlot,
  type NativeChatTranscriptSlot
} from './native-chat-transcript-slots'
import { nativeChatMessageSlotHeight } from './native-chat-message-slot-height'
import { nativeChatWorkRunMember } from '#shared/native-chat/transcript/folding/native-chat-work-run'
import { NATIVE_CHAT_ACTIVITY_ROW_GAP_PX } from './native-chat-activity-row-joins'
import { NATIVE_CHAT_TURN_BAR_JOIN_PULL_PX } from './native-chat-turn-bar-joins'
import {
  NATIVE_CHAT_ROW_GAP_PX,
  nativeChatRowHeightWithControls
} from '../../viewport/virtualization/native-chat-row-height-estimate'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import { retainBotUpdateKeys } from './native-chat-bot-chat-folds'

/** Where each row is drawn: a slot's own row or a work run's member (`member` its run position)
 *  by the slot's index; a note cluster's rows as -1. */
type SlotPlace = { at: number; inRun: boolean; member?: number }

const slotIndexes = new WeakMap<readonly NativeChatTranscriptSlot[], Map<string, SlotPlace>>()

function slotIndexById(slots: readonly NativeChatTranscriptSlot[]): Map<string, SlotPlace> {
  let index = slotIndexes.get(slots)
  if (!index) {
    index = new Map()
    for (const [at, slot] of slots.entries()) {
      if (slot.kind !== 'message') {
        continue
      }
      // A note cluster draws its members (its head included) from its own list, which a patch can't reach.
      const drawnFromList = slot.itemNotes ?? slot.updates
      if ((drawnFromList?.length ?? 0) > 0) {
        for (const member of [slot.message, ...drawnFromList!]) {
          index.set(member.id, { at: -1, inRun: false })
        }
        continue
      }
      index.set(slot.message.id, { at, inRun: slot.workRun !== undefined })
      for (const [member, row] of (slot.workRun ?? []).entries()) {
        index.set(row.id, { at, inRun: true, member })
      }
      for (const id of slot.imageViewIds ?? []) {
        index.set(id, { at: -1, inRun: false })
      }
    }
    slotIndexes.set(slots, index)
  }
  return index
}

/** A run with `current` in place of `before`, or null when the run's drawing would change: its
 *  height reads only a lead head's text, and a member's lifecycle can regroup the run. */
function withStreamedRunMember(
  slot: NativeChatMessageSlot,
  at: number | undefined,
  before: NativeChatMessage,
  current: NativeChatMessage
): NativeChatMessageSlot | null {
  const members = slot.workRun ?? []
  const isHead = slot.message === before
  if (at === undefined || members[at] !== before || before.state !== current.state) {
    return null
  }
  if (isHead) {
    const member = nativeChatWorkRunMember(before, slot.receipt !== undefined, false)
    // Null: words that head only their kept failed call.
    if (member === 'lead' || member === null) {
      return null
    }
  }
  const workRun = members.slice()
  workRun[at] = current
  // Only a thought's text changed, so the run's calls and header hold.
  noteStreamedTextStage(workRun, members)
  // The run's reader diffs against the laid-out run, so name every member changed since it.
  const laidOut = stageBesideStreamedText(workRun)
  const earlier = laidOut === members ? [] : positionsRevisedFrom(members, laidOut)
  if (earlier) {
    noteRevisedInPlace(workRun, laidOut, earlier.includes(at) ? earlier : [...earlier, at])
  }
  return { ...slot, workRun, message: isHead ? current : slot.message }
}

/** What a slot draws of its row: a streamed row that keeps these keeps its slot as built. */
function drawnFacts(message: NativeChatMessage): string {
  const content = deriveNativeChatRowContent(message.blocks)
  return [
    message.role,
    content.hasText,
    content.hasImages,
    // A bot's answer that is only the quiet marker takes no slot.
    isQuietBotResult(content.markdown),
    // Nor does a reply still held back.
    nativeChatReplyMayEndQuiet(message, true),
    nativeChatReplyMayEndQuiet(message, false),
    nativeChatReplyUndrawn(message),
    content.tools.length,
    content.subagentGroups.length,
    content.backgroundTasks.length
  ].join()
}

function sameBesideText(saved: NativeChatMessage, current: NativeChatMessage): boolean {
  return (
    saved.id === current.id &&
    saved.blocks.length === current.blocks.length &&
    saved.blocks.every((block, index) => {
      const next = current.blocks[index]
      // A text block's presentation picks how its row draws (a compaction marker, a plan card).
      return (
        block === next ||
        (block.type === 'text' && next?.type === 'text' && block.presentation === next.presentation)
      )
    }) &&
    drawnFacts(saved) === drawnFacts(current)
  )
}

/** The slot's estimate for its current text, as a full build gives it: its own estimate, with its
 *  controls (capped) when it held them, less an activity join's or turn bar's pull. Null when the built
 *  estimate can't be told apart that way. */
function streamedSlotHeight(
  slot: NativeChatMessageSlot,
  before: NativeChatMessage,
  current: NativeChatMessage,
  typography: NativeChatTranscriptSlotsInput['typography']
): number | null {
  const scale = typography?.spacingScale ?? 1
  const pull =
    (slot.followsActivity
      ? (NATIVE_CHAT_ROW_GAP_PX - NATIVE_CHAT_ACTIVITY_ROW_GAP_PX) * scale
      : 0) + (slot.barJoinsBelow ? NATIVE_CHAT_TURN_BAR_JOIN_PULL_PX * scale : 0)
  const own = nativeChatMessageSlotHeight(before, slot, typography)
  const grown = nativeChatMessageSlotHeight(current, slot, typography)
  // Each reading of the built estimate (with controls or without) that matches it.
  const readings = [
    { matches: slot.estimatedHeight === own - pull, height: grown - pull },
    {
      matches: slot.estimatedHeight === nativeChatRowHeightWithControls(own, typography) - pull,
      height: nativeChatRowHeightWithControls(grown, typography) - pull
    }
  ].filter((reading) => reading.matches)
  // At the cap both readings match; only one height for the current text is safe to give.
  const heights = new Set(readings.map((reading) => reading.height))
  return heights.size === 1 ? [...heights][0]! : null
}

/**
 * Slots built from `built` with each streaming row's current message in its slot, so a live
 * window rebuilds no transcript structure. Null when a streamed row would draw differently (its
 * first words, an image, a run's lead) or is drawn inside a note cluster, which needs a full build.
 */
function withStreamedRows(
  slots: NativeChatTranscriptSlot[],
  built: readonly NativeChatMessage[],
  rows: readonly NativeChatMessage[],
  typography?: NativeChatTranscriptSlotsInput['typography'],
  /** The only positions `rows` replaced in `built`, when known. */
  revisedAt?: readonly number[]
): NativeChatTranscriptSlot[] | null {
  if (built === rows) {
    return slots
  }
  if (built.length !== rows.length) {
    return null
  }
  let next: NativeChatTranscriptSlot[] | undefined
  const patchedAt: number[] = []
  for (const index of revisedAt ?? rows.keys()) {
    const current = rows[index]!
    const before = built[index]!
    if (before === current) {
      continue
    }
    if (!sameBesideText(before, current)) {
      return null
    }
    const place = slotIndexById(slots).get(current.id)
    // A row with no slot is not drawn (folded, or the live line's reasoning).
    if (place === undefined) {
      continue
    }
    const { at } = place
    const slot = (next ?? slots)[at]
    if (slot?.kind !== 'message') {
      return null
    }
    if (place.inRun) {
      const run = withStreamedRunMember(slot, place.member, before, current)
      if (!run) {
        return null
      }
      next ??= slots.slice()
      next[at] = run
      patchedAt.push(at)
      continue
    }
    if (slot.message !== before) {
      return null
    }
    const estimatedHeight = streamedSlotHeight(slot, before, current, typography)
    if (estimatedHeight === null) {
      return null
    }
    next ??= slots.slice()
    next[at] = { ...slot, message: current, estimatedHeight }
    patchedAt.push(at)
  }
  if (!next) {
    return slots
  }
  // A patch moves no slot, so its index holds; key readers keep what they built for `slots`.
  slotIndexes.set(next, slotIndexById(slots))
  noteStreamedTextStage(next, slots)
  noteRevisedInPlace(next, slots, patchedAt)
  return next
}

type Built = ReturnType<typeof buildNativeChatTranscript>

/** One transcript's slots across live windows: built once from its saved rows, then patched with
 *  each window's streamed rows. A full build its streamed rows needed is kept as the next base,
 *  so later windows patch from it instead of building again. */
export function createNativeChatStreamedTranscript(): (
  input: Omit<NativeChatTranscriptSlotsInput, 'messages'>,
  saved: readonly NativeChatMessage[],
  rows: readonly NativeChatMessage[],
  t?: Translate
) => Built {
  let base: {
    input: Omit<NativeChatTranscriptSlotsInput, 'messages'>
    saved: readonly NativeChatMessage[]
    rows: readonly NativeChatMessage[]
    built: Built
  } | null = null
  // The last list drawn, whose folds keep their keys; not one built and then passed over.
  let grouped: readonly NativeChatTranscriptSlot[] = []
  let lastDrawn: readonly NativeChatTranscriptSlot[] | undefined
  // The last window's rows and slots: a window revising those rows in place patches only there.
  let last: { rows: readonly NativeChatMessage[]; slots: NativeChatTranscriptSlot[] } | null = null
  function build(
    input: Omit<NativeChatTranscriptSlotsInput, 'messages'>,
    messages: readonly NativeChatMessage[],
    t?: Translate
  ): Built {
    const built = buildNativeChatTranscript({ ...input, messages, lastDrawn }, t)
    if (input.botChat && !input.unfoldBotUpdates) {
      retainBotUpdateKeys(built.slots, grouped)
    }
    return built
  }
  function drew(built: Built, slots: NativeChatTranscriptSlot[]): Built {
    if (base?.input.botChat && !base.input.unfoldBotUpdates) {
      grouped = built.slots
    }
    lastDrawn = slots
    return slots === built.slots ? built : { ...built, slots }
  }
  return (input, saved, rows, t) => {
    if (!base || base.input !== input || base.saved !== saved) {
      base = {
        input,
        saved,
        rows: saved,
        built: build(input, saved, t)
      }
      last = null
    }
    const revisedAt = last
      ? last.rows === rows
        ? []
        : positionsRevisedFrom(rows, last.rows)
      : undefined
    const slots =
      last && revisedAt
        ? withStreamedRows(last.slots, last.rows, rows, input.typography, revisedAt)
        : withStreamedRows(base.built.slots, base.rows, rows, input.typography)
    if (slots) {
      last = { rows, slots }
      return drew(base.built, slots)
    }
    base = { input, saved, rows, built: build(input, rows, t) }
    last = { rows, slots: base.built.slots }
    return drew(base.built, base.built.slots)
  }
}
