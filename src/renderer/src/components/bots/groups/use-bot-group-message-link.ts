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

export type BotGroupMemberChats = ReadonlyMap<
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

/** Where a room draws a message of a member's own chat: the id of its row, or `wait` while the room
 *  or the member's chat is still being read. */
export function findBotGroupMemberMessage(
  room: { messages: readonly BotGroupMessage[]; hasEarlier: boolean },
  chats: BotGroupMemberChats,
  { sessionId, itemId }: { sessionId: string; itemId: string }
): { rowId: string } | 'load-earlier' | 'wait' | 'missing' {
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
  return unread ? 'wait' : room.hasEarlier ? 'load-earlier' : 'missing'
}

/** A step inside a turn has only its row's key; the rows that offer Copy name their message. */
function messageRow(root: HTMLElement, id: string): HTMLElement | null {
  const named = CSS.escape(id)
  return (
    root.querySelector<HTMLElement>(`[data-native-chat-message-id="${named}"]`) ??
    root.querySelector<HTMLElement>(`[data-native-chat-row-key="${named}"]`)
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
    const found = findBotGroupMemberMessage({ messages, hasEarlier }, chats, { sessionId, itemId })
    if (found === 'wait') {
      return
    }
    if (found === 'load-earlier') {
      loadMore()
      return
    }
    if (found === 'missing') {
      consumeBotLinkItem(linked)
      tellBotLinkItem(linked, 'not_found')
      toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
      return
    }
    const root = scrollRef.current
    const { rowId } = found
    if (root) {
      revealed.current = linked
      requestNativeChatMessageReveal(root, { messageId: rowId }, { probe: false })
      const row = () => messageRow(root, rowId)
      // The turn that hides the message reads the link too, so it stays until the row is drawn.
      tellOnceInView(root, row, (inView) => {
        consumeBotLinkItem(linked)
        tellBotLinkItem(linked, inView ? 'shown' : 'unknown')
      })
    }
  }, [linked, messages, hasEarlier, chats, scrollRef])
}

/** Opens a closed turn that hides the linked message, then goes to the message. */
export function useBotGroupTurnMessageLink({
  sessionId,
  isFolded,
  open,
  rootRef,
  scrollMessageToTop
}: {
  sessionId: string
  isFolded: (itemId: string) => boolean
  open: () => void
  rootRef: RefObject<HTMLElement | null>
  scrollMessageToTop: (row: HTMLElement) => void
}): void {
  const itemId = useBotLinkItemTarget(({ target }) =>
    target?.sessionId === sessionId ? target.itemId : undefined
  )
  const folded = itemId !== undefined && isFolded(itemId)
  const opened = useRef<string | undefined>(undefined)
  const onFolded = useEffectEvent(() => open())
  useEffect(() => {
    if (folded) {
      opened.current = itemId
      onFolded()
    } else if (itemId !== undefined && opened.current === itemId) {
      opened.current = undefined
      const row = rootRef.current && messageRow(rootRef.current, itemId)
      if (row) {
        scrollMessageToTop(row)
      }
    }
  }, [folded, itemId, rootRef, scrollMessageToTop])
}
