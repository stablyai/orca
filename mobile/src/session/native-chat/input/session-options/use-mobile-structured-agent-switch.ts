import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  retireMobileStructuredAgentSwitchPick,
  setMobileStructuredAgentSwitchPick,
  useMobileStructuredAgentSwitchPick
} from '../../agent-session/mobile-structured-agent-switch-picks'
import { useMobileRegisteredAgentsRead } from '../../agent-session/use-mobile-registered-agent'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import type { MobileNativeChatAgentSwitch } from './MobileNativeChatAgentSwitchList'

/** The options sheet's Agent control; null until released and the chat's host takes a switch. */
export function useMobileStructuredAgentSwitch(args: {
  enabled: boolean
  sessionId: string | null
  /** The agent the host reports the chat runs, not the tab's launch agent. */
  activeAgent: string | null
  client: RpcClient | null
  connState: ConnectionState
  hostId: string
  worktreeId: string
}): MobileNativeChatAgentSwitch | null {
  const { enabled, sessionId, activeAgent, client, hostId, worktreeId } = args
  const connected = client !== null && args.connState === 'connected'
  const supported =
    enabled && isAgentSessionProviderSwitchReleased() && sessionId !== null && !!activeAgent
  const picked = useMobileStructuredAgentSwitchPick(supported ? sessionId : null)
  // Read on the Agent page's first open, then kept for the chat's connection rather than per visit.
  const [wantsAgents, setWantsAgents] = useState(false)
  const read = useMobileRegisteredAgentsRead(client, supported && connected && wantsAgents)
  const chatAgents = read.rows
  const failedRef = useRef(read.failed)
  useLayoutEffect(() => {
    failedRef.current = read.failed
  }, [read.failed])
  // A read that gave up starts again on the page's next visit.
  const loadAgents = useCallback(() => {
    setWantsAgents(true)
    return () => {
      if (failedRef.current) {
        setWantsAgents(false)
      }
    }
  }, [])
  // A pick another client carried out is spent: kept, it would silently undo a later switch.
  const seen = useRef({ sessionId, activeAgent })
  useEffect(() => {
    const before = seen.current
    seen.current = { sessionId, activeAgent }
    if (
      sessionId &&
      activeAgent &&
      before.sessionId === sessionId &&
      before.activeAgent !== activeAgent &&
      picked === activeAgent
    ) {
      retireMobileStructuredAgentSwitchPick(sessionId, activeAgent)
    }
  }, [sessionId, activeAgent, picked])
  const pick = useCallback(
    (agent: string) => {
      if (sessionId) {
        setMobileStructuredAgentSwitchPick(sessionId, agent)
      }
    },
    [sessionId]
  )
  return useMemo(
    () =>
      supported && activeAgent
        ? {
            activeAgent,
            selectedAgent: picked ?? activeAgent,
            pick,
            chatAgents: chatAgents?.map((row) => row.agent),
            chatAgentsFailed: read.failed,
            loadAgents,
            client,
            connected,
            hostId,
            worktreeId
          }
        : null,
    [
      supported,
      activeAgent,
      picked,
      pick,
      chatAgents,
      read.failed,
      loadAgents,
      client,
      connected,
      hostId,
      worktreeId
    ]
  )
}
