// What the transcript remembers about the window an older page lands on, and which turns an
// applied older-history page (including the mount prefetch) keeps open there.

import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { openNativeChatExpandedKeys } from '../../messages/disclosure/native-chat-expanded-keys'
import { NO_TURNS, nativeChatTurnsHeldOpen, withTurns } from './native-chat-held-open-turns'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import {
  buildNativeChatTranscript,
  type NativeChatTranscriptSlot
} from './native-chat-transcript-slots'

type HeadWindow = {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
}

export type NativeChatHeadTrack = {
  /** Whose transcript this is; another one starts over. */
  transcript: string | undefined
  /** Its older-history generation; a trim or reset records a new window. */
  generation: number | undefined
  /** Older pages applied as of the window. */
  pages: number
  /** The rows as of their last structural change: the window the next page lands on. */
  window: HeadWindow | null
  /** Turns a page would have folded, drawn open until the reader's expanded turns hold them. */
  held: ReadonlySet<string>
  /** The reader's expanded turns when `held` was handed to them; any later set has them. */
  heldSince: ReadonlySet<string> | null
}

export const NO_HEAD_TRACK: NativeChatHeadTrack = {
  transcript: undefined,
  generation: undefined,
  pages: 0,
  window: null,
  held: NO_TURNS,
  heldSince: null
}

/** One commit, as the slots hook sees it. */
export type NativeChatHeadStep = {
  transcript: string | undefined
  generation: number | undefined
  /** Older pages that added rows, counted with the update that applies each. */
  pages: number
  /** This commit's input, with the reader's own expanded turns. */
  input: NativeChatTranscriptSlotsInput
  /** `input.messages` as of their last structural change, row for row. */
  structure: readonly NativeChatMessage[]
  /** What this commit draws. */
  slots: readonly NativeChatTranscriptSlot[]
}

/** Whether an applied page continues the window it landed on: the window's first row, by id,
 *  further down, with every later row of the window right after it in order. False for a
 *  reorder, a replacement, a page that merged the window's first row into an earlier one, or a
 *  page that added nothing before the window. */
export function nativeChatPageContinuesWindow(
  previous: readonly NativeChatMessage[],
  current: readonly NativeChatMessage[]
): boolean {
  const first = previous[0]
  if (!first) {
    return false
  }
  const at = current.findIndex((message) => message.id === first.id)
  if (at <= 0) {
    return false
  }
  for (let index = 1; index < previous.length; index += 1) {
    if (current[at + index]?.id !== previous[index]!.id) {
      return false
    }
  }
  return true
}

function acceptedPage(
  head: NativeChatHeadTrack,
  step: NativeChatHeadStep,
  window: HeadWindow
): NativeChatHeadTrack {
  const { input, slots } = step
  const next = { ...head, pages: step.pages, window }
  if (!head.window || !nativeChatPageContinuesWindow(head.window.messages, input.messages)) {
    return next
  }
  // Capped as the drawn union is, so these builds draw what the reader will see.
  const expanded = openNativeChatExpandedKeys(input.expandedTurnKeys, head.held)
  // The window the page landed on, drawn as it would be now: with the reader's folds and the
  // turns already held, so what it drew is what the reader has.
  const before = {
    ...head.window,
    slots: buildNativeChatTranscript({ ...input, ...head.window, expandedTurnKeys: expanded }).slots
  }
  const held = nativeChatTurnsHeldOpen(
    before,
    { messages: input.messages, turnKeys: input.turnKeys, slots },
    expanded
  )
  if (held.size === 0) {
    return next
  }
  return { ...next, held: withTurns(head.held, held), heldSince: input.expandedTurnKeys }
}

/**
 * The head track after a commit; `head` itself when nothing changed, so the hook can store it
 * during render. Only an applied page (its count moved) that continues the window can hold a
 * turn; any other structural change only keeps the window current.
 */
export function nativeChatHeadTrackStep(
  head: NativeChatHeadTrack,
  step: NativeChatHeadStep
): NativeChatHeadTrack {
  const window = { messages: step.structure, turnKeys: step.input.turnKeys }
  if (head.transcript !== step.transcript || head.generation !== step.generation) {
    // Another transcript, or a trim or reset: the window starts over.
    return {
      ...NO_HEAD_TRACK,
      transcript: step.transcript,
      generation: step.generation,
      pages: step.pages,
      window
    }
  }
  if (head.pages !== step.pages) {
    return acceptedPage(head, step, window)
  }
  if (head.held.size > 0 && step.input.expandedTurnKeys !== head.heldSince) {
    // The reader's expanded turns took the held ones over; their status row folds them as usual.
    return { ...head, held: NO_TURNS, heldSince: null }
  }
  // A structural change (rows, or only which turn a row is in) keeps the window current.
  if (head.window?.messages !== step.structure || head.window.turnKeys !== step.input.turnKeys) {
    return { ...head, window }
  }
  return head
}
