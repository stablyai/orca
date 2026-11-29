// What the transcript remembers about the window an older page lands on, and which turns an
// applied older-history page (including the mount prefetch) keeps open there.

import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  NO_TURNS,
  nativeChatTurnsHeldOpen,
  withTurns,
  type NativeChatTranscriptBuild
} from './native-chat-held-open-turns'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'

/** The rows and what was drawn for them as of the last structural change, with the build input
 *  they were drawn from: the window the next page lands on, exactly as the reader had it. */
type HeadWindow = NativeChatTranscriptBuild & { build: object }

export type NativeChatHeadTrack = {
  /** Whose transcript this is; another one starts over. */
  transcript: string | undefined
  /** Its older-history generation; a trim or reset records a new window. */
  generation: number | undefined
  /** Older pages applied as of the window. */
  pages: number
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
  /** The structural build input this commit drew from; a new one means a new structure. */
  build: object
  /** This commit's rows; `structure` is the same rows as of their last structural change. */
  messages: readonly NativeChatMessage[]
  structure: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  /** The reader's own expanded turns (without the held ones). */
  expanded: ReadonlySet<string>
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
  const next = { ...head, pages: step.pages, window }
  if (!head.window || !nativeChatPageContinuesWindow(head.window.messages, step.messages)) {
    return next
  }
  // Against the window as it was drawn, from its own turns and statuses: a turn the reader saw
  // folded there is never opened, and one they saw open is judged by what this page draws.
  const held = nativeChatTurnsHeldOpen(
    head.window,
    { messages: step.messages, turnKeys: step.turnKeys, slots: step.slots },
    withTurns(step.expanded, head.held)
  )
  if (held.size === 0) {
    return next
  }
  return { ...next, held: withTurns(head.held, held), heldSince: step.expanded }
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
  const window: HeadWindow = {
    messages: step.structure,
    turnKeys: step.turnKeys,
    slots: step.slots,
    build: step.build
  }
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
  // The reader's expanded turns took the held ones over (their status row folds them as usual),
  // even in the commit a page lands in.
  const current =
    head.held.size > 0 && step.expanded !== head.heldSince
      ? { ...head, held: NO_TURNS, heldSince: null }
      : head
  if (current.pages !== step.pages) {
    return acceptedPage(current, step, window)
  }
  // A structural change (rows, turns, statuses or folds) keeps the window current.
  if (current.window?.messages !== step.structure || current.window.build !== step.build) {
    return { ...current, window }
  }
  return current
}
