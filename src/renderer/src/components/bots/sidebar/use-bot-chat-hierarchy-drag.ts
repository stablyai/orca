import type React from 'react'
import { useCallback, useRef, useState } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat } from '#shared/bots/bot-chat-tree'
import {
  botChatCanHaveParent,
  botChatCanHaveSubchat,
  botChatDescendantIds
} from '#shared/bots/chats/bot-chat-hierarchy'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

export const BOT_CHAT_DRAG_MIME = 'application/x-orca-bot-chat'

export type BotChatDropKind = 'nest' | 'top-level'

type BotChatDragPayload = {
  hostId: string
  botId: string
  chatId: string
}

type BotChatDropTarget = {
  kind: BotChatDropKind
  /** Target chat id when hovering a chat row, or null when hovering the dedicated top-level zone. */
  chatId: string | null
}

function readDraggedChatId(dataTransfer: DataTransfer | null, bot: Bot): string | null {
  if (!dataTransfer) {
    return null
  }
  const raw = dataTransfer.getData(BOT_CHAT_DRAG_MIME)
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'hostId' in parsed &&
      'botId' in parsed &&
      'chatId' in parsed &&
      parsed.hostId === bot.hostId &&
      parsed.botId === bot.id &&
      typeof parsed.chatId === 'string' &&
      parsed.chatId.length > 0
    ) {
      return parsed.chatId
    }
  } catch {
    return null
  }
  return null
}

/** Resolves what dropping `draggedChat` onto `targetChat` (or `null` for the top-level drop bar)
 *  would do, or `null` when the drop is not allowed (self, descendant, already same parent, etc.). */
export function resolveBotChatDropKind(
  draggedChat: BotChatTreeChat | undefined,
  targetChat: BotChatTreeChat | null,
  allChats: readonly BotChatTreeChat[]
): BotChatDropKind | null {
  if (!draggedChat || !botChatCanHaveParent(draggedChat)) {
    return null
  }
  if (targetChat === null) {
    return draggedChat.parentChatId ? 'top-level' : null
  }
  if (targetChat.chatId === draggedChat.chatId || !botChatCanHaveSubchat(targetChat)) {
    return null
  }
  if (draggedChat.parentChatId === targetChat.chatId) {
    return null
  }
  if (botChatDescendantIds(draggedChat.chatId, allChats).has(targetChat.chatId)) {
    return null
  }
  return 'nest'
}

export type BotChatRowDragBinding = {
  draggable: boolean
  isDragging: boolean
  dropKind: 'nest' | null
  onDragStart: (event: React.DragEvent<HTMLDivElement>) => void
  onDragEnd: () => void
  onDragOver: (event: React.DragEvent<HTMLDivElement>) => void
  onDragLeave: (event: React.DragEvent<HTMLDivElement>) => void
  onDrop: (event: React.DragEvent<HTMLDivElement>) => void
}

export type BotChatHierarchyDragController = {
  showTopLevelDropZone: boolean
  topLevelDropActive: boolean
  onTopLevelDragOver: (event: React.DragEvent<HTMLDivElement>) => void
  onTopLevelDragLeave: (event: React.DragEvent<HTMLDivElement>) => void
  onTopLevelDrop: (event: React.DragEvent<HTMLDivElement>) => void
  getRowBinding: (chat: BotChatTreeChat) => BotChatRowDragBinding
}

export function useBotChatHierarchyDrag(
  bot: Bot,
  allChats: readonly BotChatTreeChat[]
): BotChatHierarchyDragController {
  const sharedBot = isSharedBotHost(bot.hostId)
  const [draggingChatId, setDraggingChatId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<BotChatDropTarget | null>(null)
  const draggingChatIdRef = useRef<string | null>(null)

  const clearDrag = useCallback(() => {
    draggingChatIdRef.current = null
    setDraggingChatId(null)
    setDropTarget(null)
  }, [])

  const updateDropTarget = useCallback((next: BotChatDropTarget | null) => {
    setDropTarget((current) => {
      if (current?.kind === next?.kind && current?.chatId === next?.chatId) {
        return current
      }
      return next
    })
  }, [])

  const findDraggedChat = useCallback(
    (dataTransfer: DataTransfer | null): BotChatTreeChat | undefined => {
      const chatId = draggingChatIdRef.current ?? readDraggedChatId(dataTransfer, bot)
      if (!chatId) {
        return undefined
      }
      return allChats.find((candidate) => candidate.chatId === chatId)
    },
    [allChats, bot]
  )

  const applyParentChange = useCallback(
    (chatId: string, parentChatId: string | null) => {
      if (parentChatId !== null) {
        appStoreActions.setBotChatFold(bot.hostId, bot.id, parentChatId, 'open')
      }
      void callBotRpc(bot, 'bots.chats.setParent', {
        botId: bot.id,
        chatId,
        parentChatId
      }).catch((error: unknown) => console.error('Failed to update bot chat parent:', error))
    },
    [bot]
  )

  const draggedChat = draggingChatId
    ? allChats.find((candidate) => candidate.chatId === draggingChatId)
    : undefined
  const showTopLevelDropZone = Boolean(draggedChat?.parentChatId)
  const topLevelDropActive = dropTarget?.kind === 'top-level' && dropTarget.chatId === null

  const onTopLevelDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const source = findDraggedChat(event.dataTransfer)
      if (resolveBotChatDropKind(source, null, allChats) !== 'top-level') {
        if (dropTarget?.chatId === null) {
          updateDropTarget(null)
        }
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move'
      }
      updateDropTarget({ kind: 'top-level', chatId: null })
    },
    [allChats, dropTarget?.chatId, findDraggedChat, updateDropTarget]
  )

  const onTopLevelDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return
    }
    setDropTarget((current) => (current?.chatId === null ? null : current))
  }, [])

  const onTopLevelDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const source = findDraggedChat(event.dataTransfer)
      const kind = resolveBotChatDropKind(source, null, allChats)
      clearDrag()
      if (kind !== 'top-level' || !source) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      applyParentChange(source.chatId, null)
    },
    [allChats, applyParentChange, clearDrag, findDraggedChat]
  )

  const getRowBinding = useCallback(
    (chat: BotChatTreeChat): BotChatRowDragBinding => {
      const draggable = !sharedBot && botChatCanHaveParent(chat)
      const isDragging = draggingChatId === chat.chatId
      const dropKind =
        !sharedBot && dropTarget?.chatId === chat.chatId && dropTarget.kind === 'nest'
          ? 'nest'
          : null
      return {
        draggable,
        isDragging,
        dropKind,
        onDragStart: (event) => {
          if (!draggable) {
            event.preventDefault()
            return
          }
          event.stopPropagation()
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move'
            const payload: BotChatDragPayload = {
              hostId: bot.hostId,
              botId: bot.id,
              chatId: chat.chatId
            }
            event.dataTransfer.setData(BOT_CHAT_DRAG_MIME, JSON.stringify(payload))
            event.dataTransfer.setData('text/plain', chat.chatId)
          }
          draggingChatIdRef.current = chat.chatId
          setDraggingChatId(chat.chatId)
          setDropTarget(null)
        },
        onDragEnd: clearDrag,
        onDragOver: (event) => {
          if (sharedBot) {
            return
          }
          const source = findDraggedChat(event.dataTransfer)
          const kind = resolveBotChatDropKind(source, chat, allChats)
          if (kind !== 'nest') {
            setDropTarget((current) => (current?.chatId === chat.chatId ? null : current))
            return
          }
          event.preventDefault()
          event.stopPropagation()
          if (event.dataTransfer) {
            event.dataTransfer.dropEffect = 'move'
          }
          updateDropTarget({ kind, chatId: chat.chatId })
        },
        onDragLeave: (event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return
          }
          setDropTarget((current) => (current?.chatId === chat.chatId ? null : current))
        },
        onDrop: (event) => {
          if (sharedBot) {
            clearDrag()
            return
          }
          const source = findDraggedChat(event.dataTransfer)
          const kind = resolveBotChatDropKind(source, chat, allChats)
          clearDrag()
          if (kind !== 'nest' || !source) {
            return
          }
          event.preventDefault()
          event.stopPropagation()
          applyParentChange(source.chatId, chat.chatId)
        }
      }
    },
    [
      allChats,
      applyParentChange,
      bot.hostId,
      bot.id,
      clearDrag,
      draggingChatId,
      dropTarget,
      findDraggedChat,
      sharedBot,
      updateDropTarget
    ]
  )

  return {
    showTopLevelDropZone,
    topLevelDropActive,
    onTopLevelDragOver,
    onTopLevelDragLeave,
    onTopLevelDrop,
    getRowBinding
  }
}
