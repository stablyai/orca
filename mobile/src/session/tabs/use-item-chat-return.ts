import { useState } from 'react'
import type { MobileSessionGroups } from '../mobile-session-groups'

const MAX_STEPS = 5

/** A chat opened from Items, and the way back to where it was tapped. */
export type ItemChatStep = {
  /** The tab that showed under Items. */
  tabId: string | null
  /** The chat asked for. */
  sessionId: string | null
  reopen: () => void
}

/** Back from an item's chat reopens the item. Any other tab showing ends every step. */
export function useItemChatReturn(
  scope: Pick<MobileSessionGroups, 'tabState' | 'selection' | 'tabSwitching'>,
  /** The chat whose file covers it; Back closes that file first. */
  fileChatTabId: string | null
) {
  const { sessionTabs, tabSwitchSeqRef } = scope.tabState
  const { activeSessionTab } = scope.selection
  const [steps, setSteps] = useState<readonly (ItemChatStep & { landed?: true })[]>([])
  const step = steps.at(-1)
  const shown = fileChatTabId
    ? sessionTabs.find((tab) => tab.id === fileChatTabId)
    : activeSessionTab
  const onChat = shown?.type === 'agent-session' && shown.sessionId === step?.sessionId
  // Still opening, or refused: the tab it was tapped over still shows.
  const waiting = step && !step.landed && (shown?.id ?? null) === step.tabId
  if (step && !onChat && !waiting) {
    setSteps([])
  } else if (step && onChat && !step.landed) {
    setSteps([...steps.slice(0, -1), { ...step, landed: true }])
  }
  const canReturnToItem = Boolean(step && (onChat || waiting))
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
    if (from && activeSessionTab && from.id !== activeSessionTab.id) {
      // Refused, the chat being left stays; under Items that settles once the session shows again.
      scope.tabSwitching.switchSessionTab(from, { fallbackTabId: activeSessionTab.id })
    }
    step.reopen()
  }
  return {
    canReturnToItem,
    returnToItem,
    rememberItemChat: (next: ItemChatStep) => setSteps((held) => [...held, next].slice(-MAX_STEPS))
  }
}
