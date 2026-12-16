import { useEffect, useState } from 'react'
import { oldestStructuredAgentSessionCursor } from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { useStructuredAgentSessionRead } from '../../session/structured/read/use-structured-agent-session-read'

/** A task preview can open below the journal tail; keep reading until its turn and roster arrive. */
export function useCodexWorkerPreviewHistory(
  read: ReturnType<typeof useStructuredAgentSessionRead>,
  dispatchId: string,
  isVisible: boolean,
  incomplete: boolean
) {
  const { state, readCurrent, loadingOlder, olderHistoryGeneration, loadOlder, retainHistory } =
    read
  const [blockedPage, setBlockedPage] = useState<string>()
  const sequence = oldestStructuredAgentSessionCursor(state)?.sequence
  const needsHistory = state.hasOlder && incomplete
  const page = JSON.stringify([dispatchId, olderHistoryGeneration, sequence])
  const blocked = page === blockedPage

  useEffect(() => (isVisible ? retainHistory() : undefined), [isVisible, retainHistory])
  useEffect(() => {
    if (
      !isVisible ||
      !readCurrent ||
      loadingOlder ||
      !needsHistory ||
      sequence === undefined ||
      blocked
    ) {
      return
    }
    void loadOlder().then((result) => {
      if (result !== 'applied') {
        setBlockedPage(page)
      }
    })
  }, [isVisible, readCurrent, loadingOlder, needsHistory, sequence, blocked, loadOlder, page])

  return {
    loading: needsHistory && sequence !== undefined && !blocked,
    retry: needsHistory && blocked ? () => setBlockedPage(undefined) : undefined
  }
}
