import { useLayoutEffect, useRef, useState } from 'react'
import type { MobileSessionGroups } from '../mobile-session-groups'

const MAX_STEPS = 5

/** A chat opened from Items, and the way back to where it was tapped. */
export type ItemChatStep = {
  /** The tab that showed under Items. */
  tabId: string | null
  /** The chat asked for; null until the host has started it. */
  sessionId: string | null
  /** Opened from Activity: a full page at any width. */
  only: boolean
  reopen: () => void
}

/** Back from an item's chat reopens the item. Moving to any other tab ends every step. */
export function useItemChatReturn(
  scope: Pick<MobileSessionGroups, 'tabState' | 'selection' | 'tabSwitching'>,
  /** The chat whose file covers it; Back closes that file first. */
  fileChatTabId: string | null
) {
  const { sessionTabs, activeSessionTabId, tabSwitchSeqRef } = scope.tabState
  const { activeSessionTab } = scope.selection
  const [steps, setSteps] = useState<readonly (ItemChatStep & { landed?: true })[]>([])
  // The tab switches counted while the newest step last held, and whether its chat has gone since.
  const seen = useRef({ switches: 0, away: false })
  const step = steps.at(-1)
  const shown = fileChatTabId
    ? sessionTabs.find((tab) => tab.id === fileChatTabId)
    : activeSessionTab
  const onChat = shown?.type === 'agent-session' && shown.sessionId === step?.sessionId
  const moved = tabSwitchSeqRef.current !== seen.current.switches
  // Still opening, refused, or open before the tab list has it. A list landing is no one's pick.
  const waiting = step && !step.landed && !moved
  const canReturnToItem = Boolean(step && (waiting || (onChat && !(moved && seen.current.away))))
  if (step && !canReturnToItem && moved) {
    setSteps([])
  } else if (step && canReturnToItem && onChat && !step.landed) {
    setSteps([...steps.slice(0, -1), { ...step, landed: true }])
  }
  useLayoutEffect(() => {
    // A chat missing from a partial list keeps its step, unused, until it shows again or a tab is picked.
    seen.current = canReturnToItem
      ? { switches: tabSwitchSeqRef.current, away: false }
      : { ...seen.current, away: true }
  })
  const returnToItem = () => {
    if (!step) {
      return
    }
    setSteps(steps.slice(0, -1))
    if (!onChat) {
      // Drops the chat still opening, so it can't switch tabs under the item.
      tabSwitchSeqRef.current += 1
    }
    const from = sessionTabs.find((tab) => tab.id === step.tabId)
    if (from && from.id !== activeSessionTabId) {
      // Refused, the chat being left stays; under Items that settles once the session shows again.
      scope.tabSwitching.switchSessionTab(from, { fallbackTabId: activeSessionTabId ?? undefined })
    }
    step.reopen()
  }
  return {
    canReturnToItem,
    returnToItem,
    rememberItemChat: (next: ItemChatStep) => {
      seen.current = { switches: tabSwitchSeqRef.current, away: false }
      setSteps((held) => [...held, next].slice(-MAX_STEPS))
    },
    /** The host opened `opening` as this chat, started just now or under another id. */
    nameItemChat: (opening: ItemChatStep, sessionId: string) => {
      // The open's own tab switch is not the owner moving on.
      seen.current = { switches: tabSwitchSeqRef.current, away: false }
      setSteps((held) =>
        held.at(-1) === opening ? [...held.slice(0, -1), { ...opening, sessionId }] : held
      )
    },
    /** Items now shows beside its chats, so only a full-page item is still behind one. */
    endDockedItemChats: () => setSteps((held) => held.filter(({ only }) => only))
  }
}
