// Older owner posts the room has not loaded yet, read page by page without moving the transcript.

import { useEffect, useState } from 'react'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { BotGroupTranscript } from '../../../../shared/bots/bot-group-transcript'
import type { NativeChatRailOutlineEntry } from '../native-chat/viewport/rail/native-chat-message-rail-items'

/** Bound the outline read for very long rooms. */
const BOT_GROUP_RAIL_OUTLINE_MAX_PAGES = 50

type OutlineState = { key: string; entries: readonly NativeChatRailOutlineEntry[] }

function outlineEntry(message: BotGroupMessage): NativeChatRailOutlineEntry {
  return {
    id: message.id,
    slotIndex: null,
    text: (message.automationRun?.automation.name ?? message.text).replace(/\s+/g, ' ').trim(),
    hasImages: (message.images?.length ?? 0) > 0,
    timestamp: null
  }
}

/** The owner's posts older than the loaded window, oldest first, so the rail can list and reach
 *  them. Reads only while older history exists and the room is visible. */
export function useBotGroupRailOutline({
  group,
  threadId,
  oldestSequence,
  hasEarlier,
  isVisible
}: {
  group: Pick<BotGroup, 'id' | 'hostId'> | undefined
  threadId: string | undefined
  /** Sequence of the oldest loaded post; older pages are read before it. */
  oldestSequence: number | undefined
  hasEarlier: boolean
  isVisible: boolean
}): readonly NativeChatRailOutlineEntry[] | null {
  const groupId = group?.id
  const hostId = group?.hostId
  const key = `${hostId ?? ''}:${groupId ?? ''}:${threadId ?? ''}:${oldestSequence ?? ''}`
  const [state, setState] = useState<OutlineState | null>(null)

  useEffect(() => {
    if (!groupId || !hostId || !isVisible || !hasEarlier || oldestSequence === undefined) {
      return
    }
    let closed = false
    const read = async (): Promise<void> => {
      const entries: NativeChatRailOutlineEntry[] = []
      let before = oldestSequence
      for (let page = 0; page < BOT_GROUP_RAIL_OUTLINE_MAX_PAGES && !closed; page += 1) {
        const result = await callBotGroupRpc<BotGroupTranscript>({ hostId }, 'bots.groups.read', {
          groupId,
          threadId,
          beforeSequence: before
        })
        if (closed) {
          return
        }
        const older = result.messages.filter((message) => message.sequence < before)
        entries.unshift(
          ...older.filter((message) => message.author.kind === 'owner').map(outlineEntry)
        )
        const first = older[0]?.sequence
        if (!result.hasEarlier || first === undefined || first >= before) {
          break
        }
        before = first
      }
      if (!closed) {
        setState({ key, entries })
      }
    }
    void read().catch(() => undefined)
    return () => {
      closed = true
    }
  }, [groupId, hostId, threadId, oldestSequence, hasEarlier, isVisible, key])

  // Keep the last outline for this room while a new oldest row's outline is read.
  const room = key.slice(0, key.lastIndexOf(':'))
  if (!hasEarlier || state === null || state.key.slice(0, state.key.lastIndexOf(':')) !== room) {
    return null
  }
  return state.entries
}
