import { useCallback, useSyncExternalStore } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { structuredAgentSessionOptionStamp } from '../../../../../../src/shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import { mobileStructuredSessionStatusFeed } from '../../agent-session/mobile-structured-session-status-feed'
import { subscribeToNothing } from '../../../../../../src/shared/collections/subscribe-to-nothing'

// Track other devices’ picks only while the host status feed is enabled.
export function useMobileStructuredSessionOptionStamp(args: {
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
}): string | undefined {
  const { client, sessionId, enabled } = args
  const feed = enabled && client && sessionId ? mobileStructuredSessionStatusFeed(client) : null
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener) : subscribeToNothing()),
    [feed]
  )
  const readStamp = (): string | undefined => {
    const summary = feed && sessionId ? feed.getSnapshot().get(sessionId) : undefined
    if (summary === undefined) {
      return undefined
    }
    return JSON.stringify([structuredAgentSessionOptionStamp(summary), summary.hostExecutionPhase])
  }
  return useSyncExternalStore(subscribe, readStamp, readStamp)
}
