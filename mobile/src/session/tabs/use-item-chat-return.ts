import { useLayoutEffect, useRef, useState } from 'react'
import type { MobileSessionGroups } from '../mobile-session-groups'
import type { MobileSessionTab } from './mobile-session-tabs'
import { pendingSelectionTabId } from './pending-session-selection'

const MAX_STEPS = 5

/** What Items showed when a chat was tapped there. */
type ItemReturn = {
  /** Opened from Activity: a full page at any width. */
  only: boolean
  reopen: () => void
}
type ItemChat = { id: string; sessionId: string }

/** Back from an item's chat reopens the item. Moving to any other tab ends every step. */
export function useItemChatReturn(
  scope: Pick<MobileSessionGroups, 'tabState' | 'selection' | 'tabSwitching'>,
  /** The chat whose file covers it; Back closes that file first. */
  fileChat: MobileSessionTab | null
) {
  const { activeSessionTabId, activeSessionTabIdRef, tabSwitchSeqRef } = scope.tabState
  const { activeSessionTab, pendingSelectionRef } = scope.selection
  const [steps, setSteps] = useState<
    readonly (ItemReturn & { fromTabId: string | null; chat: ItemChat })[]
  >([])
  // The tab switches counted when the newest step's chat last showed, and whether it has gone.
  const seen = useRef({ switches: 0, away: false })
  const step = steps.at(-1)
  const shown = fileChat ?? activeSessionTab
  const onChat = shown
    ? shown.type === 'agent-session' && shown.sessionId === step?.chat.sessionId
    : // Just opened, before the tab list has it.
      step?.chat.id === activeSessionTabId &&
      step?.chat.id === pendingSelectionTabId(pendingSelectionRef.current)
  const moved = tabSwitchSeqRef.current !== seen.current.switches
  const canReturnToItem = step !== undefined && onChat && !(moved && seen.current.away)
  if (step && moved && !canReturnToItem) {
    setSteps([])
  }
  useLayoutEffect(() => {
    if (!step) {
      return
    }
    // A chat a partial list lacks keeps its step, unused, until it shows again or a tab is picked.
    seen.current = canReturnToItem
      ? { switches: tabSwitchSeqRef.current, away: false }
      : { ...seen.current, away: true }
  })
  const returnToItem = () => {
    if (!step) {
      return
    }
    setSteps(steps.slice(0, -1))
    const from = scope.tabState.sessionTabs.find((tab) => tab.id === step.fromTabId)
    if (from && from.id !== activeSessionTabId) {
      // Refused, the chat being left stays; under Items that settles once the session shows again.
      scope.tabSwitching.switchSessionTab(from, { fallbackTabId: step.chat.id })
    }
    step.reopen()
  }
  return {
    canReturnToItem,
    /** Only a chat on screen may hold native Back: a blank one that froze would have no way out. */
    holdsBack: canReturnToItem && shown !== null,
    returnToItem,
    /** Called as `chat` is about to show; one still opening, or refused, leaves no step. */
    rememberItemChat: (chat: ItemChat, item: ItemReturn) => {
      const fromTabId = activeSessionTabIdRef.current
      seen.current = { switches: tabSwitchSeqRef.current, away: false }
      setSteps((held) => [...held, { ...item, fromTabId, chat }].slice(-MAX_STEPS))
    },
    /** Items now shows beside its chats, so only a full-page item is still behind one. */
    endDockedItemChats: () =>
      setSteps((held) => (held.every(({ only }) => only) ? held : held.filter(({ only }) => only)))
  }
}
