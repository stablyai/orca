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
  rows: (items: readonly AgentJournalRenderItem[]) => readonly AgentJournalRenderItem[]
  project: (items: readonly AgentJournalRenderItem[]) => Transcript
}

/** For a reader that never shows reply text. */
export const holdsEveryReply = (): boolean => true

// Anything more than text reaches the pane first, which then passes its own rows down.
function runsAhead({ items }: StreamedReply, live: readonly AgentJournalRenderItem[]): boolean {
  return live !== items && rowsBesideStreamedText(live) === rowsBesideStreamedText(items)
}

function streamedTranscript(
  reply: StreamedReply,
  live: readonly AgentJournalRenderItem[]
): Transcript {
  return runsAhead(reply, live) ? reply.project(live) : reply.transcript
}

/** What `read` makes of the pane's rows with the newest reply text. More than text waits for the
 *  next `reply`, which may come late, so what was last read stays until then. */
export function createStreamedRowsReader<T>(
  reply: StreamedReply,
  read: (rows: readonly AgentJournalRenderItem[]) => T
): () => T {
  let last: { live: readonly AgentJournalRenderItem[]; value: T } | null = null
  return () => {
    const live = reply.owner.getSnapshot().state.items
    const ahead = last?.live !== live && runsAhead(reply, live)
    if (!last || ahead) {
      last = { live, value: read(ahead ? reply.rows(live) : reply.transcript.journalItems) }
    }
    return last.value
  }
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
