// The transcript's head track around its build: settled before it, a page judged after it.

import { useLayoutEffect, useMemo, useState } from 'react'
import { openNativeChatExpandedKeys } from '../../messages/disclosure/native-chat-expanded-keys'
import {
  createNativeChatCommittedWindow,
  nativeChatHeadTrackAcceptPage,
  nativeChatHeadTrackSettle,
  nativeChatHeadTrackStart
} from './native-chat-head-track'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'

type ExpandedTurnsUpdate = (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void

/** Before the build: the settled head and the expanded turns the build draws, held ones open. */
export function useNativeChatHeadTrack(
  paging: { transcript: string | undefined; generation: number | undefined; pages: number },
  expandedTurnKeys: ReadonlySet<string>
) {
  const { transcript, generation, pages } = paging
  const headPaging = useMemo(
    () => ({ transcript, generation, pages, expanded: expandedTurnKeys }),
    [transcript, generation, pages, expandedTurnKeys]
  )
  // Starts with the pages already applied, so mounting never judges or stores anything.
  const [head, setHead] = useState(() => nativeChatHeadTrackStart(headPaging))
  // Settled before the build: a head from another transcript, or turns the reader took over, never
  // draw. It is `head` itself on ordinary renders.
  const settled = nativeChatHeadTrackSettle(head, headPaging)
  // A held turn draws as the reader's own expanded turn (under the same cap) until theirs hold it.
  const drawnExpandedTurnKeys = useMemo(
    () =>
      settled.held.size === 0
        ? expandedTurnKeys
        : openNativeChatExpandedKeys(expandedTurnKeys, settled.held),
    [expandedTurnKeys, settled.held]
  )
  // The window as last committed: recorded after each commit, never during render.
  const [committedWindow] = useState(createNativeChatCommittedWindow)
  return { head, setHead, settled, headPaging, drawnExpandedTurnKeys, committedWindow }
}

/** After the build: judges an applied page and returns what this render draws. */
export function useNativeChatHeldOpenBuild<Built extends { slots: NativeChatTranscriptSlot[] }>(
  track: ReturnType<typeof useNativeChatHeadTrack>,
  {
    built,
    rebuild,
    messages,
    saved,
    turnKeys,
    expandedTurnKeys,
    setExpandedTurnKeys
  }: {
    built: Built
    /** This render's build with these expanded turns. */
    rebuild: (expandedTurnKeys: ReadonlySet<string>) => Built
    messages: readonly NativeChatMessage[]
    /** The rows as of their last structural change. */
    saved: readonly NativeChatMessage[]
    turnKeys: readonly (string | undefined)[]
    expandedTurnKeys: ReadonlySet<string>
    setExpandedTurnKeys: ExpandedTurnsUpdate
  }
): Built {
  const { head, setHead, settled, headPaging, drawnExpandedTurnKeys, committedWindow } = track
  // Only an applied older page (its count moved) can hold a turn. The head changes only for a
  // page, a hold, a release or a new transcript, each of which the next render reads back as
  // equal, so storing it during render settles in one more pass and the page's own commit draws
  // the held turn. The committed window matters only while the page count differs from the
  // settled head's, which this render resolves, so a result kept for equal inputs stays right.
  const nextHead = useMemo(
    () =>
      settled.pages === headPaging.pages
        ? settled
        : nativeChatHeadTrackAcceptPage(settled, headPaging, committedWindow.read(), {
            messages,
            turnKeys,
            slots: built.slots
          }),
    [settled, headPaging, committedWindow, messages, turnKeys, built.slots]
  )
  if (nextHead !== head) {
    setHead(nextHead)
  }
  // React finishes this pass before it reruns with the stored head, and the virtualizer anchors a
  // page during render: this pass already draws the turns the page holds, so the page is anchored
  // on the reader's rows, not on a list that folded them away.
  const drawn =
    nextHead.held !== settled.held && nextHead.held.size > 0
      ? rebuild(openNativeChatExpandedKeys(expandedTurnKeys, nextHead.held))
      : built
  const { slots } = drawn
  // What this commit drew: the rows as of their last structural change, their turns and slots.
  useLayoutEffect(() => {
    committedWindow.record({ messages: saved, turnKeys, slots, expanded: expandedTurnKeys })
  }, [committedWindow, saved, turnKeys, slots, expandedTurnKeys])
  useLayoutEffect(() => {
    if (head.held.size === 0) {
      return
    }
    // Hands the reader the very set drawn, so taking the held turns over rebuilds nothing.
    setExpandedTurnKeys((current) =>
      current === expandedTurnKeys
        ? drawnExpandedTurnKeys
        : openNativeChatExpandedKeys(current, head.held)
    )
  }, [head.held, expandedTurnKeys, drawnExpandedTurnKeys, setExpandedTurnKeys])
  return drawn
}
