import { createContext, useCallback, useRef, type PointerEvent, type RefObject } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import { nativeChatComposerHandleForElement } from '@/store/native-chat/mounted-composers/native-chat-composer-destination'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import type { UseProjectGroupHeaderDragArgs } from '@/components/sidebar/worktree-list/drag/project-group-header-drag-contract'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

type ChatDrag = (event: PointerEvent<HTMLElement>, bot: BotRef, chatId: string) => void

export const BotChatDragContext = createContext<ChatDrag | null>(null)

// Pointer capture keeps event.target on the sidebar even over a different pane's editor.
export function dropSidebarBot(
  event: globalThis.PointerEvent,
  entries: readonly BotSidebarSelectionEntry[],
  keys: readonly string[],
  chatId?: string
): boolean {
  const hit = document.elementFromPoint(event.clientX, event.clientY)
  const root = hit?.closest<HTMLElement>('[data-native-chat-composer-scope]')
  if (!root) {
    return false
  }
  // Consume a batch too, so the sidebar cannot reorder by the editor's Y coordinate.
  if (keys.length !== 1) {
    return true
  }
  const handle = nativeChatComposerHandleForElement(root)
  const entry = entries.find((candidate) => candidate.id === keys[0])
  if (entry?.kind === 'bot' && !entry.bot.paused && hit && handle?.contains(hit)) {
    handle.insertBotMention?.(entry.bot, chatId)
  }
  return true
}

// Chat rows share the card's drag threshold, floating copy and cancellation, never its reorder.
export function useBotChatDrag(
  entries: readonly BotSidebarSelectionEntry[],
  list: RefObject<HTMLElement | null>,
  groups: Pick<
    UseProjectGroupHeaderDragArgs,
    'sidebarProjectGroupHeaderIdsByBucket' | 'projectGroupById'
  >
): ChatDrag {
  const chat = useRef<string | null>(null)
  const { onHandlePointerDown } = useFloatingProjectGroupHeaderDrag({
    ...groups,
    canReorder: false,
    getScrollContainer: () => list.current,
    onCommitHeaderOrder: () => {},
    onWindowDrop: (event, id) =>
      chat.current !== null && dropSidebarBot(event, entries, [id], chat.current)
  })
  return useCallback(
    (event, bot, chatId) => {
      event.stopPropagation()
      if (onHandlePointerDown(event, botSidebarEntryKey(bot))) {
        chat.current = chatId
      }
    },
    [onHandlePointerDown]
  )
}
