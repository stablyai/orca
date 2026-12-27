// Older owner posts the room has not loaded yet, read page by page without moving the transcript.

import { useEffect, useRef, useState } from 'react'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import type { BotGroup, BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import type { BotGroupTranscript } from '../../../../../shared/bots/groups/bot-group-transcript'
import type { NativeChatRailOutlineEntry } from '../../native-chat/viewport/rail/native-chat-message-rail-items'
import { botGroupRailReplyPreview } from './bot-group-message-rail-items'

/** Pages read per pass; a pass that stops earlier than the room's start resumes on the next pass. */
const BOT_GROUP_RAIL_OUTLINE_PAGES_PER_PASS = 50
/** Bound the outline read for very long rooms. */
const BOT_GROUP_RAIL_OUTLINE_MAX_PAGES = 500

type OutlineCache = {
  room: string
  /** Owner posts read so far that are older than the loaded window, oldest first. */
  entries: NativeChatRailOutlineEntry[]
  /** Sequence to read before next; null once the room's start was reached. */
  nextBefore: number | null
  pagesRead: number
  /** The outline covers every post older than this sequence, up to where nextBefore stopped.
   *  Only moves back as earlier pages load; a loaded window that starts later leaves a gap. */
  coveredFrom: number
  /** Sequences of the cached owner posts, so a refilled gap slots into the right place. */
  sequences: Map<string, number>
  /** While a gap from a forward reset is being refilled: where the gap ends, and the cursor to
   *  restore once it is filled (null when the outline had already reached the room's start). */
  gap: { end: number; resumeBefore: number | null } | null
}

function outlineEntry(message: BotGroupMessage): NativeChatRailOutlineEntry {
  const reply = botGroupRailReplyPreview([message], message.id)
  return {
    id: message.id,
    slotIndex: null,
    text: (message.automationRun?.automation.name ?? message.text).replace(/\s+/g, ' ').trim(),
    hasImages: (message.images?.length ?? 0) > 0,
    timestamp: message.createdAt,
    reply: reply || undefined
  }
}

/** The owner's posts older than the loaded window, oldest first, so the rail can list and reach
 *  them. Reads only while older history exists and the room is visible, and keeps what it read
 *  for the room so loading earlier pages never re-reads the same history. */
export function useBotGroupRailOutline({
  group,
  threadId,
  oldestSequence,
  hasEarlier,
  isVisible
}: {
  group: Pick<BotGroup, 'id' | 'hostId' | 'members' | 'remoteMembers'> | undefined
  threadId: string | undefined
  /** Sequence of the oldest loaded post; older pages are read before it. */
  oldestSequence: number | undefined
  hasEarlier: boolean
  isVisible: boolean
}): readonly NativeChatRailOutlineEntry[] | null {
  const groupId = group?.id
  const hostId = group?.hostId
  const room = `${hostId ?? ''}:${groupId ?? ''}:${threadId ?? ''}`
  // A member change can rewrite the replies stored on older posts, so previews read under the
  // previous membership are dropped and read again.
  const members = [
    ...(group?.members ?? []).map((member) => member.sessionId),
    ...(group?.remoteMembers ?? []).map((member) => JSON.stringify(member))
  ].join('|')
  const [cache, setCacheState] = useState<OutlineCache | null>(null)
  const cacheRef = useRef<OutlineCache | null>(null)
  const setCache = (next: OutlineCache): void => {
    cacheRef.current = next
    setCacheState(next)
  }
  const [pass, setPass] = useState(0)

  const membersRef = useRef<{ room: string; members: string } | null>(null)
  useEffect(() => {
    const previous = membersRef.current
    membersRef.current = { room, members }
    if (
      previous !== null &&
      previous.room === room &&
      previous.members !== members &&
      cacheRef.current !== null
    ) {
      cacheRef.current = null
      setCacheState(null)
    }
  }, [room, members])

  useEffect(() => {
    if (!groupId || !hostId || !isVisible || !hasEarlier || oldestSequence === undefined) {
      return
    }
    let closed = false
    const read = async (): Promise<void> => {
      // Start from what this room already read, or from the oldest loaded post.
      let current: OutlineCache =
        cacheRef.current !== null && cacheRef.current.room === room
          ? { ...cacheRef.current, entries: [...cacheRef.current.entries] }
          : {
              room,
              entries: [],
              nextBefore: oldestSequence,
              pagesRead: 0,
              coveredFrom: oldestSequence,
              sequences: new Map(),
              gap: null
            }
      // A same-room reset (a member change replaces retained history) can move the loaded window
      // forward and unload posts the outline never read. Read that gap again from the new start.
      let gap = current.gap
      if (oldestSequence > current.coveredFrom) {
        // A reset during an unfinished refill keeps the older gap end and the cursor from before it.
        gap = gap ?? { end: current.coveredFrom, resumeBefore: current.nextBefore }
        current.nextBefore = oldestSequence
        current.coveredFrom = oldestSequence
        current.pagesRead = 0
      } else if (oldestSequence < current.coveredFrom) {
        current.coveredFrom = oldestSequence
      }
      current.gap = gap
      // Earlier pages loaded into the transcript: continue above them only if not read yet.
      if (current.nextBefore !== null && current.nextBefore > oldestSequence) {
        current.nextBefore = oldestSequence
      }
      if (
        current.nextBefore === null ||
        (gap === null && current.pagesRead >= BOT_GROUP_RAIL_OUTLINE_MAX_PAGES)
      ) {
        return
      }
      const end = Math.min(
        current.pagesRead + BOT_GROUP_RAIL_OUTLINE_PAGES_PER_PASS,
        BOT_GROUP_RAIL_OUTLINE_MAX_PAGES
      )
      while (
        !closed &&
        current.nextBefore !== null &&
        current.pagesRead < (gap !== null ? BOT_GROUP_RAIL_OUTLINE_MAX_PAGES : end)
      ) {
        const before = current.nextBefore
        const result = await callBotGroupRpc<BotGroupTranscript>({ hostId }, 'bots.groups.read', {
          groupId,
          threadId,
          beforeSequence: before
        })
        if (closed) {
          return
        }
        const older = result.messages.filter((message) => message.sequence < before)
        const known = new Set(current.entries.map((entry) => entry.id))
        const first = older[0]?.sequence
        const sequences = new Map(current.sequences)
        const added = older
          .filter((message) => message.author.kind === 'owner' && !known.has(message.id))
          .map((message) => {
            sequences.set(message.id, message.sequence)
            return outlineEntry(message)
          })
        const entries = [...current.entries, ...added].sort(
          (a, b) => (sequences.get(a.id) ?? 0) - (sequences.get(b.id) ?? 0)
        )
        current = {
          room,
          entries,
          sequences,
          coveredFrom: current.coveredFrom,
          nextBefore: !result.hasEarlier || first === undefined || first >= before ? null : first,
          pagesRead: current.pagesRead + 1,
          gap
        }
        // The gap is filled once a page reaches back to what the outline already covered. Continue
        // from the cursor the outline had before the reset instead of rereading cached history.
        if (gap !== null && (current.nextBefore === null || current.nextBefore <= gap.end)) {
          if (current.nextBefore !== null) {
            current.nextBefore = gap.resumeBefore
          }
          gap = null
          current.gap = null
        }
        setCache(current)
      }
      if (
        !closed &&
        current.nextBefore !== null &&
        current.pagesRead < BOT_GROUP_RAIL_OUTLINE_MAX_PAGES
      ) {
        setPass((value) => value + 1)
      }
    }
    void read().catch(() => undefined)
    return () => {
      closed = true
    }
  }, [groupId, hostId, threadId, oldestSequence, hasEarlier, isVisible, room, pass, members])

  if (!hasEarlier || cache === null || cache.room !== room) {
    return null
  }
  return cache.entries
}
