// Which turns an applied older-history page (including the mount prefetch) keeps open, judged
// against the window the page landed on exactly as it was last committed.

import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  NO_TURNS,
  nativeChatTurnsHeldOpen,
  withTurns,
  type NativeChatTranscriptBuild
} from './native-chat-held-open-turns'

/** Changes only when a page is applied, turns are held or released, or the transcript starts
 *  over, so ordinary commits leave it, and the render, alone. */
export type NativeChatHeadTrack = {
  /** Whose transcript this is; another one starts over. */
  transcript: string | undefined
  /** Its older-history generation; a trim or reset starts over. */
  generation: number | undefined
  /** Older pages applied as of the last judged page. */
  pages: number
  /** Turns a page would have folded, drawn open until the reader's expanded turns hold them. */
  held: ReadonlySet<string>
  /** The reader's expanded turns when `held` was handed to them; any later set has them. */
  heldSince: ReadonlySet<string> | null
}

/** What a render knows before it builds. */
export type NativeChatHeadPaging = {
  transcript: string | undefined
  generation: number | undefined
  /** Older pages that added rows, counted with the update that applies each. */
  pages: number
  /** The reader's own expanded turns (without the held ones). */
  expanded: ReadonlySet<string>
}

/** The window a transcript last committed, recorded after each commit: a render reads the one
 *  before it, and a render React discards or repeats never moves it. */
export function createNativeChatCommittedWindow(): {
  read: () => NativeChatTranscriptBuild | null
  record: (window: NativeChatTranscriptBuild) => void
} {
  let committed: NativeChatTranscriptBuild | null = null
  return {
    read: () => committed,
    record: (window) => {
      committed = window
    }
  }
}

/** A head for a transcript as it stands: its pages so far are never judged. */
export function nativeChatHeadTrackStart(paging: NativeChatHeadPaging): NativeChatHeadTrack {
  return {
    transcript: paging.transcript,
    generation: paging.generation,
    pages: paging.pages,
    held: NO_TURNS,
    heldSince: null
  }
}

/**
 * Before the build: another transcript or generation starts over, and held turns the reader's
 * expanded turns took over are released, so neither a stale head nor a handed-over turn feeds this
 * render's build. `head` itself when neither applies.
 */
export function nativeChatHeadTrackSettle(
  head: NativeChatHeadTrack,
  paging: NativeChatHeadPaging
): NativeChatHeadTrack {
  if (head.transcript !== paging.transcript || head.generation !== paging.generation) {
    return nativeChatHeadTrackStart(paging)
  }
  if (head.held.size > 0 && paging.expanded !== head.heldSince) {
    return { ...head, held: NO_TURNS, heldSince: null }
  }
  return head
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

/**
 * After the build: only an applied page (its count moved) that continues the committed window
 * can hold a turn, judged against that window's own turns and statuses, so a turn the reader saw
 * folded there is never opened. `settled` itself when no page was applied.
 */
export function nativeChatHeadTrackAcceptPage(
  settled: NativeChatHeadTrack,
  paging: NativeChatHeadPaging,
  committed: NativeChatTranscriptBuild | null,
  current: NativeChatTranscriptBuild
): NativeChatHeadTrack {
  if (settled.pages === paging.pages) {
    return settled
  }
  const next = { ...settled, pages: paging.pages }
  if (!committed || !nativeChatPageContinuesWindow(committed.messages, current.messages)) {
    return next
  }
  const held = nativeChatTurnsHeldOpen(committed, current, withTurns(paging.expanded, settled.held))
  if (held.size === 0) {
    return next
  }
  return { ...next, held: withTurns(settled.held, held), heldSince: paging.expanded }
}

/** One render: settle, then judge a page. `head` itself unless a page, a hold, a release or a
 *  new transcript changed something, so equal inputs always reach the same head. */
export function nativeChatHeadTrackStep(
  head: NativeChatHeadTrack,
  paging: NativeChatHeadPaging,
  committed: NativeChatTranscriptBuild | null,
  current: NativeChatTranscriptBuild
): NativeChatHeadTrack {
  return nativeChatHeadTrackAcceptPage(
    nativeChatHeadTrackSettle(head, paging),
    paging,
    committed,
    current
  )
}
