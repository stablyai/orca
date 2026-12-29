import { useCallback, useMemo, useState, type RefObject } from 'react'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import type { BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'
import { botGroupPostAnswer } from '#shared/bots/groups/bot-group-post-answer'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group-schema'
import type { BotGroupTranscript } from '#shared/bots/groups/bot-group-transcript'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatRailVirtualItem } from '../../native-chat/viewport/rail/native-chat-active-rail-item'
import type {
  NativeChatRailItem,
  NativeChatRailRow
} from '../../native-chat/viewport/rail/native-chat-message-rail-items'
import { NativeChatMessageRail } from '../../native-chat/viewport/rail/NativeChatMessageRail'
import { useNativeChatMessageRail } from '../../native-chat/viewport/rail/use-native-chat-message-rail'
import { useNativeChatRailOutline } from '../../native-chat/viewport/rail/use-structured-agent-session-rail-outline'

const NO_ROWS: readonly NativeChatRailVirtualItem[] = []

type RemoteReply = NonNullable<BotGroupMessage['remoteAsks']>[number]['reply']
const remoteAnswer = (reply: RemoteReply) => (reply?.kind === 'answer' ? reply.text : '')

/** Native chat's rail over a room: the posts its owner typed, with older ones as the host lists them.
 *  It keeps its own state, so browsing it does not render the room. */
export function BotGroupMessageRail({
  data,
  threadId,
  rows,
  ownerRows,
  scrollRef,
  rowsRef,
  isVisible,
  openMessage
}: {
  data: BotGroupTranscript
  threadId: string | undefined
  /** The room as it is drawn, one entry per virtual row. */
  rows: readonly BotGroupRoomRow[]
  ownerRows: ReadonlyMap<string, NativeChatMessage>
  scrollRef: RefObject<HTMLDivElement | null>
  rowsRef: RefObject<(() => readonly NativeChatRailVirtualItem[]) | null>
  isVisible: boolean
  /** Goes to a post, loading earlier pages until it is there; `onEnd` runs when it stops trying. */
  openMessage: (id: string, focus: boolean, onFound: () => void, onEnd: () => void) => void
}): React.JSX.Element {
  const { id: groupId, hostId } = data.group
  const read = useCallback(
    () =>
      callBotGroupRpc({ hostId }, 'bots.groups.read', { groupId, threadId, outline: true }).then(
        ({ outline }) => outline ?? null
      ),
    [hostId, groupId, threadId]
  )
  const outline = useNativeChatRailOutline({
    chatKey: `${hostId}:${threadId ?? groupId}`,
    window: {
      epoch: groupId,
      oldestLoadedSequence: data.messages[0]?.sequence ?? null,
      hasOlder: data.hasEarlier,
      contextFloor: 0
    },
    enabled: isVisible,
    read
  })
  const slots = useMemo(
    () =>
      rows.map((row): NativeChatRailRow => ({
        // An automation's post is served as its owner's, but nobody typed it.
        message: row.detached || row.memorySource ? undefined : ownerRows.get(row.id),
        turnKey: row.serves?.id ?? row.rootRequestId ?? row.id
      })),
    [rows, ownerRows]
  )
  const turnRows = useMemo(() => {
    const lines = new Map(data.messages.map((message) => [message.id, message]))
    const messages = [...ownerRows.values()].map((post): NativeChatMessage => {
      // An answer that came after later posts stands on a line of its own.
      const { turns = [], remoteAsks = [] } = lines.get(post.id) ?? {}
      const answers = [
        ...turns.map(({ operationId, botName, reply }) =>
          botGroupPostAnswer(botName, reply ?? lines.get(`reply:${operationId}`)?.turns[0]?.reply)
        ),
        ...remoteAsks.map(({ requestId, name, reply }) =>
          botGroupPostAnswer(
            name,
            remoteAnswer(reply) ||
              remoteAnswer(lines.get(`reply:${requestId}`)?.remoteAsks?.[0]?.reply)
          )
        )
      ]
      const text = answers.findLast(Boolean) ?? ''
      return { ...post, role: 'assistant', blocks: [{ type: 'text', text }] }
    })
    return { messages, turnKeys: messages.map(({ id }) => id) }
  }, [data.messages, ownerRows])
  const readMounted = useCallback(() => rowsRef.current?.() ?? NO_ROWS, [rowsRef])
  const rail = useNativeChatMessageRail({
    scrollRef,
    slots,
    turnRows,
    virtualItems: readMounted,
    outline
  })
  const [pendingId, setPendingId] = useState<string | null>(null)
  const { onActivate } = rail
  const onSelect = useCallback(
    ({ id, slotIndex }: NativeChatRailItem) => {
      openMessage(
        id,
        false,
        () => onActivate(id),
        () => setPendingId((current) => (current === id ? null : current))
      )
      setPendingId(slotIndex === null ? id : null)
    },
    [onActivate, openMessage]
  )
  return (
    <NativeChatMessageRail
      rail={rail}
      onSelect={onSelect}
      pendingId={pendingId}
      listEnabled={isVisible}
    />
  )
}
