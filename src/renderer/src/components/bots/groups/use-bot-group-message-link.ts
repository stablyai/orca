import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  consumeBotLinkItem,
  useBotLinkItemTarget
} from '@/lib/agent-session/open/bot-link-item-target'
import { tellBotLinkItem } from '@/lib/agent-session/open/bot-link-item-outcome'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  findBotGroupRoomOfSession,
  isBotGroupMemberSession,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupTurn
} from '#shared/bots/groups/bot-group'
import { requestNativeChatMessageReveal } from '../../native-chat/composer/reply/native-chat-reply-context'
import { tellOnceInView } from '../../native-chat/viewport/navigation/use-native-chat-rail-jump-landing'
import type { BotGroupSession } from './BotGroupSessionReader'

type BotGroupMemberChats = ReadonlyMap<
  string,
  Pick<BotGroupSession, 'groupTurnItems' | 'readCurrent' | 'hasOlder'>
>

function turnItems(
  turn: BotGroupTurn,
  chats: BotGroupMemberChats
): readonly AgentJournalRenderItem[] {
  return turn.frozenItems ?? chats.get(turn.sessionId)?.groupTurnItems(turn.operationId) ?? []
}

/** Whether one of the row's turns has this item of its member's own chat. */
export function botGroupRowHasItem(
  row: BotGroupMessage,
  itemId: string,
  chats: BotGroupMemberChats
): boolean {
  return row.turns.some((turn) => turnItems(turn, chats).some((item) => item.itemId === itemId))
}

/** Where a room draws a message of a member's own chat: the id of its row, or `wait` while the
 *  member's chat is still being read. A room reads no chat of a removed member (`isRead`), so it can't
 *  tell which rows that one's turns have. */
export function findBotGroupMemberMessage(
  room: { messages: readonly BotGroupMessage[]; hasEarlier: boolean; isRead: boolean },
  chats: BotGroupMemberChats,
  { sessionId, itemId }: { sessionId: string; itemId: string }
): { rowId: string } | 'load-earlier' | 'wait' | 'missing' | 'cannot-tell' {
  const chat = chats.get(sessionId)
  const chatRead = chat?.readCurrent === true && !chat.hasOlder
  let unread = !chat?.readCurrent
  for (const message of room.messages) {
    for (const turn of message.turns) {
      if (turn.sessionId !== sessionId) {
        continue
      }
      const items = turnItems(turn, chats)
      const item = items.find((entry) => entry.itemId === itemId)
      // The room draws what the member was asked as the person's post, not as its chat's row.
      if (
        itemId === agentJournalSubmissionKey(turn.operationId) ||
        (item?.body.kind === 'message' && item.body.role === 'user')
      ) {
        return { rowId: message.author.kind === 'owner' ? message.id : turn.operationId }
      }
      if (item) {
        return { rowId: itemId }
      }
      unread ||= items.length === 0 && turn.error === undefined && !chatRead
    }
  }
  if (unread && room.isRead) {
    return 'wait'
  }
  return room.hasEarlier ? 'load-earlier' : unread ? 'cannot-tell' : 'missing'
}

const LINKED_ITEM = 'data-bot-group-linked-item'

/** A step inside a turn has only its row's key; the rows that offer Copy name their message. A row that
 *  holds the linked item among others is marked with it by its turn. */
export function botGroupMessageRow(root: HTMLElement, id: string): HTMLElement | null {
  const named = CSS.escape(id)
  return (
    root.querySelector<HTMLElement>(`[data-native-chat-message-id="${named}"]`) ??
    root.querySelector<HTMLElement>(`[data-native-chat-row-key="${named}"]`) ??
    root.querySelector<HTMLElement>(`[${LINKED_ITEM}="${named}"]`)
  )
}

/** The reader took over, so a message still being looked for must not pull them away. */
export function dropBotGroupMessageLink(): void {
  const { target } = useBotLinkItemTarget.getState()
  if (target && isBotGroupMemberSession(target.sessionId)) {
    consumeBotLinkItem(target)
    tellBotLinkItem(target, 'unknown')
  }
}

/** Goes to a linked message of a member's own chat, which only its room shows. */
export function useBotGroupMessageLink({
  roomId,
  groups,
  isVisible,
  messages,
  hasEarlier,
  readers,
  chats,
  loadEarlier,
  scrollRef
}: {
  roomId: string
  groups: readonly BotGroup[]
  isVisible: boolean
  messages: readonly BotGroupMessage[]
  /** Undefined until the room is read. */
  hasEarlier: boolean | undefined
  readers: readonly { sessionId: string }[]
  chats: BotGroupMemberChats
  loadEarlier: () => void
  scrollRef: RefObject<HTMLElement | null>
}): void {
  const linked = useBotLinkItemTarget(({ target }) => {
    if (!isVisible || !target?.itemId || !isBotGroupMemberSession(target.sessionId)) {
      return null
    }
    const room = findBotGroupRoomOfSession(groups, target.sessionId)
    return room && (room.threadId ?? room.group.id) === roomId ? target : null
  })
  const loadMore = useEffectEvent(() => loadEarlier())
  const revealed = useRef<typeof linked>(null)
  useEffect(() => {
    if (!linked?.itemId || hasEarlier === undefined || revealed.current === linked) {
      return
    }
    const { sessionId, itemId } = linked
    const isRead = readers.some((reader) => reader.sessionId === sessionId)
    const room = { messages, hasEarlier, isRead }
    const found = findBotGroupMemberMessage(room, chats, { sessionId, itemId })
    if (found === 'wait') {
      return
    }
    if (found === 'load-earlier') {
      loadMore()
      return
    }
    if (found === 'missing' || found === 'cannot-tell') {
      consumeBotLinkItem(linked)
      tellBotLinkItem(linked, found === 'missing' ? 'not_found' : 'unknown')
      toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
      return
    }
    const root = scrollRef.current
    const { rowId } = found
    if (root) {
      revealed.current = linked
      requestNativeChatMessageReveal(root, { messageId: rowId }, { probe: false })
      const row = () => botGroupMessageRow(root, rowId)
      // The turn that hides the message reads the link too, so it stays until the row is drawn.
      tellOnceInView(root, row, (inView) => {
        consumeBotLinkItem(linked)
        tellBotLinkItem(linked, inView ? 'shown' : 'unknown')
      })
    }
  }, [linked, messages, hasEarlier, readers, chats, scrollRef])
}

/** Opens a closed turn that hides the linked message, then goes to the message. */
export function useBotGroupTurnMessageLink({
  sessionId,
  isFolded,
  rowKeyOf,
  open,
  rootRef,
  scrollMessageToTop
}: {
  sessionId: string
  isFolded: (itemId: string) => boolean
  /** The row of this turn that draws the item; null while none does. */
  rowKeyOf: (itemId: string) => string | null
  open: () => void
  rootRef: RefObject<HTMLElement | null>
  scrollMessageToTop: (row: HTMLElement) => void
}): void {
  const itemId = useBotLinkItemTarget(({ target }) =>
    target?.sessionId === sessionId ? target.itemId : undefined
  )
  const folded = itemId !== undefined && isFolded(itemId)
  const rowKey = itemId === undefined || folded ? null : rowKeyOf(itemId)
  const marked = useRef<Element | null>(null)
  useEffect(() => {
    const row =
      itemId === undefined || rowKey === null
        ? null
        : rootRef.current?.querySelector(`[data-native-chat-row-key="${CSS.escape(rowKey)}"]`)
    if (itemId === undefined || !row) {
      return
    }
    // Kept after the link is used: the list still aligns to this row once its rows are measured.
    marked.current?.removeAttribute(LINKED_ITEM)
    marked.current = row
    row.setAttribute(LINKED_ITEM, itemId)
  }, [itemId, rowKey, rootRef])
  const opened = useRef<string | undefined>(undefined)
  const onFolded = useEffectEvent(() => open())
  useEffect(() => {
    if (folded) {
      opened.current = itemId
      onFolded()
    } else if (itemId !== undefined && opened.current === itemId) {
      opened.current = undefined
      const row = rootRef.current && botGroupMessageRow(rootRef.current, itemId)
      if (row) {
        scrollMessageToTop(row)
      }
    }
  }, [folded, itemId, rootRef, scrollMessageToTop])
}
