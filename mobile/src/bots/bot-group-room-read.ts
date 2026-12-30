// Each room's last read, kept on the phone: a room opened again shows it at once while it is read again.
import { useCallback, useMemo } from 'react'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  reduceBotGroupTranscript,
  type BotGroupTranscript,
  type BotGroupTranscriptAction
} from '../../../src/shared/bots/groups/bot-group-transcript'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { hostQueryKey, type HostQueryKey } from '../query/host-query-key'
import type { PersistedHostFamily } from '../query/host-query-persistence'
import { BotGroupRoomReadSchema } from './bot-group-operations'
import type { BotGroupRoomPlace } from './bot-group-room-host'

/** Enough of a room to fill the screen while it is read again. */
const KEPT_POSTS = 12

const roomFamily: PersistedHostFamily<BotGroupTranscript> = {
  family: 'bots.groups.room',
  persist: {
    version: 1,
    dataSchema: BotGroupRoomReadSchema,
    // Its newest posts, less the tool rows a turn opens to.
    strip: (room) => {
      const messages = room.messages.slice(-KEPT_POSTS).map((message) => ({
        ...message,
        turns: message.turns.map(({ frozenItems: _rows, ...turn }) => turn)
      }))
      const first = messages[0]?.sequence ?? 0
      return {
        ...room,
        messages,
        replies: room.replies?.filter(({ order }) => order.after >= first),
        beforeSequence: undefined,
        hasEarlier: room.hasEarlier || messages.length < room.messages.length
      }
    }
  }
}
// The room's own notices keep it fresh.
const ROOM_META = { streamBacked: true, persist: roomFamily.persist }

/** The original room's last read, or a thread's; null before its first. */
export function useBotGroupRoomRead(
  { pairedHostId, executionHost, groupId }: BotGroupRoomPlace,
  threadId: string | undefined
) {
  const queryClient = useQueryClient()
  const queryKey = useMemo(
    () =>
      hostQueryKey(
        pairedHostId,
        roomFamily.family,
        { exec: executionHost ?? LOCAL_EXECUTION_HOST_ID },
        { group: groupId, thread: threadId ?? null }
      ),
    [groupId, pairedHostId, executionHost, threadId]
  )
  const { data } = useQuery<BotGroupTranscript, Error, BotGroupTranscript, HostQueryKey>({
    queryKey,
    queryFn: skipToken,
    meta: ROOM_META,
    structuralSharing: false,
    notifyOnChangeProps: ['data']
  })
  // Older pages and answers land on the room they were asked for, open or not.
  const apply = useCallback(
    (action: BotGroupTranscriptAction) => {
      queryClient.setQueryData<BotGroupTranscript>(
        queryKey,
        (current) => reduceBotGroupTranscript(current ?? null, action) ?? undefined
      )
    },
    [queryClient, queryKey]
  )
  return { data: data ?? null, apply }
}
