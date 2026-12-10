import { useEffect, useRef, useState } from 'react'
import { useSessionRouteRequest } from './use-session-route-request'
import { SESSION_PANE_INTENT_PARAM, decodeSubagentRouteId } from './session-pane-intent'

/** The subagent a worktree-list tap asked this session to open, once per pane intent. */
export function useMobileSessionSubagentLink(): {
  pendingSubagentId: string | null
  subagentOpened: (agentId: string) => void
} {
  const arrival = useSessionRouteRequest('subagent', SESSION_PANE_INTENT_PARAM, 'paneKey')
  const value = decodeSubagentRouteId(arrival?.value ?? '')
  const [pending, setPending] = useState(value)
  const seen = useRef(arrival)
  useEffect(() => {
    if (arrival === seen.current) {
      return
    }
    seen.current = arrival
    setPending(value)
  }, [arrival, value])
  return {
    pendingSubagentId: pending,
    subagentOpened: (agentId: string) => {
      setPending((current) => (current === agentId ? null : current))
    }
  }
}
