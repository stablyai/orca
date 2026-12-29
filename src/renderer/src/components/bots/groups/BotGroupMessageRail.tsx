import { useCallback, useMemo, useState, type RefObject } from 'react'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import type { BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'
import { outlineReplyProse } from '#shared/agent-session/view/messages/agent-session-outline-text'
import { botGroupLineAnswer } from '#shared/bots/groups/bot-group-post-answer'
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

const postOf = ({
  id,
  serves,
  rootRequestId
}: Pick<BotGroupRoomRow, 'id' | 'serves' | 'rootRequestId'>): string =>
  serves?.id ?? rootRequestId ?? id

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
  const listed = useNativeChatRailOutline({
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
        turnKey: postOf(row)
      })),
    [rows, ownerRows]
  )
  // The last answer each post led to, on whichever loaded line it stands.
  const answers = useMemo(() => {
    const found = new Map<string, string>()
    for (const message of data.messages) {
      const answer = botGroupLineAnswer(message)
      if (answer) {
        found.set(postOf(message), answer)
      }
    }
    return found
  }, [data.messages])
  const turnRows = useMemo(() => {
    const messages = [...ownerRows.values()].map((post): NativeChatMessage => ({
      ...post,
      role: 'assistant',
      blocks: [{ type: 'text', text: answers.get(post.id) ?? '' }]
    }))
    return { messages, turnKeys: messages.map(({ id }) => id) }
  }, [answers, ownerRows])
  // The host's list is read once; an answer to an older post can arrive after that.
  const outline = useMemo(
    () =>
      listed && [...answers.keys()].some((id) => !ownerRows.has(id))
        ? listed.map((entry) => {
            const answer = answers.get(entry.id)
            return answer ? { ...entry, reply: outlineReplyProse(answer) } : entry
          })
        : listed,
    [answers, listed, ownerRows]
  )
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
