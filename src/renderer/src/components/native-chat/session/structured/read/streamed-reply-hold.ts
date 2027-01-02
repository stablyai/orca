import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { desktopStructuredTranscript } from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'
import type {
  StructuredAgentSessionReadOwner,
  StructuredAgentSessionReadSnapshot
} from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-contract'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  onlyReplyTextAhead,
  sameFields
} from '#shared/agent-session/view/live-read/streamed-reply-text-ahead'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const SNAPSHOT_STATE = new Set(['state'])

/** The owner's snapshot, kept while a reply only grows: the transcript draws that text by itself,
 *  so the pane around it has nothing to redraw. */
export function useHeldReadSnapshot(
  owner: StructuredAgentSessionReadOwner,
  mayHold: (() => boolean) | undefined
): StructuredAgentSessionReadSnapshot {
  const getSnapshot = useMemo(() => {
    if (!mayHold) {
      return owner.getSnapshot
    }
    let held: StructuredAgentSessionReadSnapshot | null = null
    return () => {
      const next = owner.getSnapshot()
      if (
        held === null ||
        (held !== next &&
          !(
            mayHold() &&
            sameFields(held, next, SNAPSHOT_STATE) &&
            onlyReplyTextAhead(held.state, next.state, desktopStructuredTranscript.messages)
          ))
      ) {
        held = next
      }
      return held
    }
  }, [mayHold, owner])
  return useSyncExternalStore(owner.subscribe, getSnapshot, getSnapshot)
}

type Transcript = {
  journalItems: readonly AgentJournalRenderItem[]
  messages: NativeChatMessage[]
}

/** The reply text a held pane is behind on; null where the pane draws every revision itself. */
export type StreamedReply = {
  owner: Pick<StructuredAgentSessionReadOwner, 'subscribe' | 'getSnapshot'>
  /** The pane's own rows, which the transcript below was projected from. */
  items: readonly AgentJournalRenderItem[]
  transcript: Transcript
  project: (items: readonly AgentJournalRenderItem[]) => Transcript
}

function streamedTranscript(
  { items, project, transcript }: StreamedReply,
  live: readonly AgentJournalRenderItem[]
): Transcript {
  // Anything more than text reaches the pane first, which then passes its own rows down.
  return live === items || rowsBesideStreamedText(live) !== rowsBesideStreamedText(items)
    ? transcript
    : project(live)
}

/** The transcript as of now, for a press that reads a reply's words. */
export function readStreamedTranscript(reply: StreamedReply): Transcript {
  return streamedTranscript(reply, reply.owner.getSnapshot().state.items)
}

/** The owner's rows as of now, for a reader that follows reply text a held pane leaves out. */
export function useLiveJournalItems(
  owner: StreamedReply['owner'] | null | undefined
): readonly AgentJournalRenderItem[] | null {
  return useSyncExternalStore(
    owner?.subscribe ?? subscribeToNothing,
    useCallback(() => owner?.getSnapshot().state.items ?? null, [owner])
  )
}

/** The pane's transcript with the newest reply text in it. */
export function useStreamedTranscript(
  reply: StreamedReply | null,
  settled: Transcript
): Transcript {
  const live = useLiveJournalItems(reply?.owner)
  const streamed = useMemo(
    () => (reply && live ? streamedTranscript(reply, live) : null),
    [reply, live]
  )
  return streamed ?? settled
}
