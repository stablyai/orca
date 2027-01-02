import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { useMobileStructuredAgentState } from '../../agent-session/use-mobile-structured-agent-state'
import type { useMobileStructuredTranscript } from './use-mobile-structured-transcript'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type MobileDrawnTranscript = {
  messages: NativeChatMessage[]
  turnJournal: NativeChatTurnJournal | null
}

/** The reply text a held screen is behind on. */
export type MobileStreamedReply = {
  subscribe: (listener: () => void) => () => void
  read: () => MobileDrawnTranscript
  /** The words just read are on screen. */
  drawn: () => void
}

function createStreamedRead(
  live: () => readonly AgentJournalRenderItem[],
  items: readonly AgentJournalRenderItem[],
  settled: MobileDrawnTranscript,
  project: (items: readonly AgentJournalRenderItem[]) => MobileDrawnTranscript
): MobileStreamedReply['read'] {
  let last = { rows: items, transcript: settled }
  return () => {
    const rows = live()
    // Anything more than text reaches the screen first, which then passes its own rows down.
    if (rows !== last.rows && rowsBesideStreamedText(rows) === rowsBesideStreamedText(items)) {
      last = { rows, transcript: project(rows) }
    }
    return last.transcript
  }
}

/** What a transcript follows while the screen around it holds still. */
export function useMobileStreamedReply(
  holds: boolean,
  chat: {
    sessionState: Pick<
      ReturnType<typeof useMobileStructuredAgentState>,
      'state' | 'states' | 'streamedTextDrawn'
    >
    sessionKey: string | null
    transcript: Pick<
      ReturnType<typeof useMobileStructuredTranscript>,
      'messages' | 'projectItems' | 'drawMessages'
    >
    turnJournal: NativeChatTurnJournal
  }
): MobileStreamedReply | null {
  const { sessionKey, turnJournal } = chat
  const { state, states, streamedTextDrawn } = chat.sessionState
  const { messages, projectItems, drawMessages } = chat.transcript
  const { items } = state
  return useMemo(
    () =>
      holds
        ? {
            subscribe: states.subscribe,
            drawn: streamedTextDrawn,
            read: createStreamedRead(
              () => states.read(sessionKey).items,
              items,
              { messages, turnJournal },
              (live) => {
                const rows = projectItems(live)
                return {
                  messages: drawMessages(rows),
                  turnJournal: { ...turnJournal, items: rows }
                }
              }
            )
          }
        : null,
    [
      drawMessages,
      holds,
      items,
      messages,
      projectItems,
      sessionKey,
      states,
      streamedTextDrawn,
      turnJournal
    ]
  )
}

/** The screen's transcript with the newest reply text in it. */
export function useMobileStreamedTranscript(
  reply: MobileStreamedReply | null,
  settled: MobileDrawnTranscript
): MobileDrawnTranscript {
  const read = reply?.read ?? null
  const streamed = useSyncExternalStore(
    reply?.subscribe ?? subscribeToNothing,
    () => read?.() ?? null,
    () => read?.() ?? null
  )
  useLayoutEffect(() => reply?.drawn(), [reply, streamed])
  return streamed ?? settled
}
