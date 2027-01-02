import { useLayoutEffect } from 'react'
import type { ChatHistoryPlacement, ChatHistoryResults } from './palette-chat-history-placement'

/** Records each painted list and selection, which later names are placed around. */
export function usePaintedChatHistory(
  { search, paint, expanded }: ChatHistoryResults,
  placement: ChatHistoryPlacement,
  painted: boolean,
  slotMayGrow: boolean
): void {
  useLayoutEffect(() => {
    paint.record(painted ? { ...placement, search, expanded, slotMayGrow } : null)
  }, [expanded, paint, painted, placement, search, slotMayGrow])
}
