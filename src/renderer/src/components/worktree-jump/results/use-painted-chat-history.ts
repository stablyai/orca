import { useLayoutEffect } from 'react'
import type { ChatHistoryPlacement, ChatHistoryResults } from './palette-chat-history-placement'

/** Records each painted list and selection, which later names are placed around. */
export function usePaintedChatHistory(
  { search, paint, expanded }: ChatHistoryResults,
  placement: ChatHistoryPlacement,
  painted: boolean,
  slotIsBelowSelection: boolean
): void {
  useLayoutEffect(() => {
    paint.record(painted ? { ...placement, search, expanded, slotIsBelowSelection } : null)
  }, [expanded, paint, painted, placement, search, slotIsBelowSelection])
}
