import { useNativeChatPaneLifetimeEffect } from '../../pane/ownership/native-chat-pane-lifetime'
import { useNativeChatConversationKey } from './use-native-chat-conversation-key'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionContextClearOutstanding,
  latestAgentSessionContextClearSequence
} from '#shared/agent-session/conversation-context/agent-session-context-clear'
import {
  rowsBesideStreamedText,
  streamedRowsFromFloor
} from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'

/** Matches the transcript's `duration-150` fade, so the swap happens while it is invisible. */
export const NATIVE_CHAT_CONTEXT_CLEAR_FADE_MS = 150

type ClearFloorState = {
  epoch: string | null
  /** The sequence the transcript starts from: its latest `/clear` divider, 0 for none. */
  floor: number
  /** A clear that landed live, waiting for the old transcript to fade out. */
  fading: number | null
  /** When the fade that `fading` waits on began, if this view's press began it. */
  fadedSince: number | null
  /** Bumped per live clear; keys the list so nothing the cleared transcript held carries over. */
  clears: number
  /** This view's /clear awaiting its divider: its press time and the newest row drawn then. */
  sent: { at: number; tail: number } | null
}

/** Show history after the latest clear; fade live clears before swapping, but preserve scroll for historical dividers.
 * A sent /clear fades the transcript at once: the host stops the old agent before its divider lands. */
export function useNativeChatContextClearFloor(
  epoch: string | null,
  items: readonly AgentJournalRenderItem[],
  liveWhileHistorical?: readonly AgentJournalRenderItem[]
): {
  rows: readonly AgentJournalRenderItem[]
  /** The sequence `rows` start from. */
  floor: number
  clearing: boolean
  clears: number
  /** Names the conversation shown: its journal and the live `/clear`s this tab has seen in it. */
  conversationKey: string
  /** Call as this view's /clear goes out; the returned restore shows the transcript again if refused. */
  onClearSent: () => () => void
} {
  // A streaming reply never moves the /clear floor, so its text revisions keep this memo.
  const clearRows = rowsBesideStreamedText(items)
  const latest = useMemo(() => latestAgentSessionContextClearSequence(clearRows), [clearRows])
  const liveRows = liveWhileHistorical ? rowsBesideStreamedText(liveWhileHistorical) : undefined
  const liveLatest = useMemo(
    () => (liveRows ? latestAgentSessionContextClearSequence(liveRows) : undefined),
    [liveRows]
  )
  const [state, setState] = useState<ClearFloorState>(() => ({
    epoch,
    floor: latest,
    fading: null,
    fadedSince: null,
    clears: 0,
    sent: null
  }))
  // The newest row the last commit drew: a divider past it arrived live, not from an older page.
  const tail = items.at(-1)?.sequence ?? 0
  const drawnTail = useRef(tail)
  useEffect(() => {
    drawnTail.current = tail
  }, [tail])
  const onClearSent = useCallback(() => {
    const sent = { at: Date.now(), tail: drawnTail.current }
    setState((prior) => ({ ...prior, sent }))
    return () => setState((prior) => (prior.sent === sent ? { ...prior, sent: null } : prior))
  }, [])

  let current = state
  if (epoch !== state.epoch) {
    // A new journal (first read, rewind, or chat swap) starts with its own clear floor and 0 live clears.
    current = { epoch, floor: latest, fading: null, fadedSince: null, clears: 0, sent: null }
    setState(current)
  } else if (liveLatest !== undefined && liveLatest > state.floor) {
    current = {
      ...state,
      floor: liveLatest,
      fading: null,
      fadedSince: null,
      sent: state.sent && liveLatest > state.sent.tail ? null : state.sent
    }
    setState(current)
  } else if (liveLatest === undefined && latest > (state.fading ?? state.floor)) {
    // A divider past the press answers it, so the press stops hiding anything.
    const { sent } = state
    const answered = sent !== null && latest > sent.tail
    const waiting = answered ? null : sent
    current =
      latest > drawnTail.current
        ? { ...state, fading: latest, fadedSince: answered ? sent.at : null, sent: waiting }
        : { ...state, floor: latest, sent: waiting }
    setState(current)
  } else if (
    state.sent !== null &&
    !agentSessionContextClearOutstanding(items, latest, state.sent.tail)
  ) {
    // No row the press hid is loaded any more (a snapshot past its divider).
    current = { ...state, sent: null }
    setState(current)
  }

  const { fading, fadedSince } = current
  // Held hidden until a divider newer than the press lands; a refused clear fades back in.
  const awaitingDivider = agentSessionContextClearOutstanding(
    items,
    latest,
    current.sent?.tail ?? null
  )
  useNativeChatPaneLifetimeEffect(
    useCallback(() => {
      if (fading === null) {
        return
      }
      // A press that already faded the transcript out swaps as soon as its divider lands.
      const elapsed = fadedSince === null ? 0 : Date.now() - fadedSince
      const timer = setTimeout(
        () =>
          setState((prior) =>
            prior.fading === fading
              ? {
                  ...prior,
                  floor: fading,
                  fading: null,
                  fadedSince: null,
                  clears: prior.clears + 1
                }
              : prior
          ),
        Math.max(0, NATIVE_CHAT_CONTEXT_CLEAR_FADE_MS - elapsed)
      )
      return () => clearTimeout(timer)
    }, [fadedSince, fading])
  )

  const floor = liveLatest === undefined ? current.floor : latest
  const rows = useMemo(() => streamedRowsFromFloor(items, floor), [floor, items])
  const conversationKey = useNativeChatConversationKey(epoch, current.clears)
  return {
    rows,
    floor,
    clearing: fading !== null || awaitingDivider,
    clears: current.clears,
    conversationKey,
    onClearSent
  }
}
