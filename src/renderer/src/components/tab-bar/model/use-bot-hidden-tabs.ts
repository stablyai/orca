// Top tab bar state for parked bot chats: partitions hidden tabs out of the visible strip,
// switches focus to Home when an active tab becomes hidden, and wires Hide / Unhide RPC actions.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { useBotOwnChatTree } from '../../bots/chat-tree/use-bot-chat-tree'
import type { TabBarItem } from './tab-bar-item-model'
import {
  partitionBotHiddenTabItems,
  pickFallbackVisibleTab,
  type BotHiddenTabEntry,
  type BotTabHideControl
} from './bot-hidden-tabs'

export type BotHiddenTabsState = {
  visibleItems: TabBarItem[]
  hiddenItems: BotHiddenTabEntry[]
  hideControlByItemId: ReadonlyMap<string, BotTabHideControl>
  hideTab: (itemId: string) => void
  unhideChat: (chatId: string) => void
}

export function useBotHiddenTabs({
  orderedItems,
  pinnedHomeId,
  activeSessionTabId,
  bot,
  sharedBot,
  onActivateFallback
}: {
  orderedItems: readonly TabBarItem[]
  pinnedHomeId: string | null
  activeSessionTabId: string | null
  bot: Bot | null
  sharedBot: boolean
  onActivateFallback: (item: TabBarItem) => void
}): BotHiddenTabsState {
  const t = useTranslate()
  const activeBot = bot && !sharedBot ? bot : null
  const chatTree = useBotOwnChatTree(activeBot)
  const activeBlockedReason = t(
    'bots.chats.hideBlockedActive',
    'Wait until this chat is idle to hide it'
  )
  const treeChats = chatTree.state === 'ready' ? chatTree.chats : null
  const partition = useMemo(
    () =>
      partitionBotHiddenTabItems({
        orderedItems,
        pinnedHomeId,
        bot: activeBot,
        sharedBot,
        treeChats,
        activeBlockedReason
      }),
    [orderedItems, pinnedHomeId, activeBot, sharedBot, treeChats, activeBlockedReason]
  )
  const prevVisibleIdsRef = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const prevVisible = prevVisibleIdsRef.current
    const currentVisible = new Set(partition.visibleItems.map((item) => item.id))
    prevVisibleIdsRef.current = currentVisible
    if (
      activeSessionTabId &&
      prevVisible.has(activeSessionTabId) &&
      partition.hiddenItems.some((entry) => entry.item.id === activeSessionTabId)
    ) {
      const fallback = pickFallbackVisibleTab(
        partition.visibleItems,
        pinnedHomeId,
        activeSessionTabId
      )
      if (fallback) {
        onActivateFallback(fallback)
      }
    }
  }, [
    activeSessionTabId,
    onActivateFallback,
    partition.hiddenItems,
    partition.visibleItems,
    pinnedHomeId
  ])

  const latestSelectionRef = useRef({
    activeSessionTabId,
    visibleItems: partition.visibleItems,
    pinnedHomeId
  })
  useEffect(() => {
    latestSelectionRef.current = {
      activeSessionTabId,
      visibleItems: partition.visibleItems,
      pinnedHomeId
    }
  }, [activeSessionTabId, partition.visibleItems, pinnedHomeId])

  const sendHidden = useCallback(
    (chatId: string, hidden: boolean, hidingItemId?: string) => {
      if (!activeBot) {
        return
      }
      void callBotRpc(activeBot, 'bots.chats.setHidden', {
        botId: activeBot.id,
        chatIds: [chatId],
        hidden
      })
        .then(({ chats: [outcome] }) => {
          if (outcome?.status === 'refused') {
            toast.error(outcome.reason)
            return
          }
          const latest = latestSelectionRef.current
          if (hidden && hidingItemId && latest.activeSessionTabId === hidingItemId) {
            const fallback = pickFallbackVisibleTab(
              latest.visibleItems,
              latest.pinnedHomeId,
              hidingItemId
            )
            if (fallback) {
              onActivateFallback(fallback)
            }
          }
        })
        .catch((error: unknown) => {
          if (isMethodMissing(error, HOSTS_BEFORE.v1_4_328)) {
            toast.error(t('bots.chats.hideUnsupportedHost', 'Update this Orca host to hide chats.'))
            return
          }
          toast.error(t('bots.chats.hideFailed', 'Could not update chat visibility.'))
          console.error('Failed to update hidden state of bot chat tab:', error)
        })
    },
    [activeBot, onActivateFallback, t]
  )

  const hideTab = useCallback(
    (itemId: string) => {
      const control = partition.hideControlByItemId.get(itemId)
      if (!control || control.blockedReason) {
        return
      }
      sendHidden(control.chatId, true, itemId)
    },
    [partition.hideControlByItemId, sendHidden]
  )

  const unhideChat = useCallback(
    (chatId: string) => {
      sendHidden(chatId, false)
    },
    [sendHidden]
  )

  return {
    visibleItems: partition.visibleItems,
    hiddenItems: partition.hiddenItems,
    hideControlByItemId: partition.hideControlByItemId,
    hideTab,
    unhideChat
  }
}
