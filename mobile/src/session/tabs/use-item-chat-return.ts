import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MobileSessionGroups } from '../mobile-session-groups'
import type { MobileSessionTab } from './mobile-session-tabs'
import { pendingSelectionTabId } from './pending-session-selection'
import type { SessionStep } from '../motion/SessionStepStage'

const MAX_STEPS = 5

/** What Items showed when a chat was tapped there. */
type ItemReturn = {
  /** Opened from Activity: a full page at any width. */
  only: boolean
  reopen: () => void
}
/** The tab a step leads back from: a chat's session, or a link's page. `fileChatId`: the chat behind
 *  the file a link was tapped in. */
type ItemChat = { id: string; sessionId?: string; pageId?: string | null; fileChatId?: string }

type Step = { item: ItemReturn | null; fromTabId: string | null; chat: ItemChat }

const outlivesDock = ({ item }: Step): boolean => !item || item.only

/** The step Back uses: the nearest item, or chat other than this one whose tab is still there. Reads
 *  the tabs, once, only for a chat step: their list changes with every title and status. */
function backTarget(steps: readonly Step[], tabs: readonly MobileSessionTab[]): number {
  let target = steps.findLastIndex(({ item }) => item !== null)
  for (const { id } of target < steps.length - 1 ? tabs : []) {
    if (id !== steps.at(-1)?.chat.id) {
      target = Math.max(
        target,
        steps.findLastIndex(({ fromTabId }) => fromTabId === id)
      )
    }
  }
  return target
}

/** Back from an item's chat reopens the item; from a chat or link opened in another tab, it shows that
 *  tab. Moving to any other tab ends every step. */
export function useItemChatReturn(
  scope: Pick<MobileSessionGroups, 'tabState' | 'selection' | 'tabSwitching'>,
  /** The chat whose file covers it; Back closes that file first. */
  fileChat: MobileSessionTab | null,
  /** Back shows a file again, still opened from this chat. */
  onFileReturn: (file: { fileId: string; chatId: string }) => void
) {
  const { sessionTabs, activeSessionTabId, activeSessionTabIdRef, tabSwitchSeqRef } = scope.tabState
  const { activeSessionTab, pendingSelectionRef, linkTabRef } = scope.selection
  const [steps, setSteps] = useState<readonly Step[]>([])
  // The tab switches counted when the newest step's chat last showed, and whether it has gone.
  const seen = useRef({ switches: 0, away: false })
  // Slides the tab in as a page over the last one, or back off it.
  const stepRef = useRef<SessionStep>(null)
  const step = steps.at(-1)
  const shown = fileChat ?? activeSessionTab
  const onChat = shown
    ? shown.type === 'agent-session'
      ? shown.sessionId === step?.chat.sessionId
      : shown.type === 'browser' &&
        shown.id === step?.chat.id &&
        shown.browserPageId === step?.chat.pageId
    : // Just opened, before the tab list has it.
      step?.chat.id === activeSessionTabId &&
      step?.chat.id === pendingSelectionTabId(pendingSelectionRef.current)
  const moved = tabSwitchSeqRef.current !== seen.current.switches
  const here = step !== undefined && onChat && !(moved && seen.current.away)
  const targetAt = useMemo(
    () => (here ? backTarget(steps, sessionTabs) : -1),
    [here, sessionTabs, steps]
  )
  const canReturnToItem = here && targetAt !== -1
  if (step && moved && !here) {
    setSteps([])
  }
  useLayoutEffect(() => {
    if (!step) {
      return
    }
    // A chat a partial list lacks keeps its step, unused, until it shows again or a tab is picked.
    seen.current = here
      ? { switches: tabSwitchSeqRef.current, away: false }
      : { ...seen.current, away: true }
  })
  const returnToItem = () => {
    const target = steps[targetAt]
    if (!step || !target) {
      return
    }
    setSteps(steps.slice(0, targetAt))
    // Drops any chat still opening, so it can't land behind what Back shows.
    tabSwitchSeqRef.current += 1
    const from = sessionTabs.find((tab) => tab.id === target.fromTabId)
    if (from && from.id !== activeSessionTabId) {
      if (!target.item) {
        stepRef.current = { kind: 'pop', tabId: from.id, at: Date.now() }
      }
      // Refused, the chat being left stays; under Items that settles once the session shows again.
      scope.tabSwitching.switchSessionTab(from, { fallbackTabId: step.chat.id })
      if (target.chat.fileChatId) {
        onFileReturn({ fileId: from.id, chatId: target.chat.fileChatId })
      }
    }
    target.item?.reopen()
  }
  /** Called as `chat` is about to show; one still opening, or refused, leaves no step. `item` is
   *  null for a chat opened from another chat, or a link's tab. */
  const rememberItemChat = useCallback(
    (chat: ItemChat, item: ItemReturn | null, fromTabId = activeSessionTabIdRef.current) => {
      if (!item && chat.id === fromTabId) {
        return
      }
      if (!item) {
        stepRef.current = { kind: 'push', tabId: chat.id, at: Date.now() }
      }
      seen.current = { switches: tabSwitchSeqRef.current, away: false }
      setSteps((held) => [...held, { item, fromTabId, chat }].slice(-MAX_STEPS))
    },
    [activeSessionTabIdRef, tabSwitchSeqRef]
  )
  const fileChatId = fileChat?.id
  useLayoutEffect(() => {
    // The tab drawn, as the list that brings the link's tab may already have replaced it.
    linkTabRef.current.onShow = (id) => {
      if (activeSessionTabId === null && steps.length === 0) {
        return
      }
      const chat = { id, pageId: linkTabRef.current.pageId, fileChatId }
      const link = { item: null, fromTabId: activeSessionTabId, chat }
      // With no way back, a step would only cost a search per tab-list change.
      if (backTarget([...steps, link], scope.tabState.sessionTabsRef.current) !== -1) {
        rememberItemChat(chat, null, activeSessionTabId)
      }
    }
  })
  return {
    canReturnToItem,
    /** Only a chat on screen may hold native Back: a blank one that froze would have no way out. */
    holdsBack: canReturnToItem && shown !== null,
    returnToItem,
    rememberItemChat,
    stepRef,
    /** Items now shows beside its chats, so of the items only a full-page one is still behind one. */
    endDockedItemChats: () =>
      setSteps((held) => (held.every(outlivesDock) ? held : held.filter(outlivesDock)))
  }
}
