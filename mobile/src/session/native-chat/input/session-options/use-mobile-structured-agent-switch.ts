import { useCallback, useEffect, useMemo, useState } from 'react'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  observeMobileStructuredAgentSwitchRunning,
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
  // Read only while the Agent page is open; its rows stay for the connection, so a reconnect with
  // the page closed reads nothing, and a read that gave up starts again on the next visit.
  const [wantsAgents, setWantsAgents] = useState(false)
  const read = useMobileRegisteredAgentsRead(client, supported && connected && wantsAgents)
  const chatAgents = read.rows
  const loadAgents = useCallback(() => {
    setWantsAgents(true)
    return () => setWantsAgents(false)
  }, [])
  useEffect(() => {
    if (sessionId && activeAgent) {
      observeMobileStructuredAgentSwitchRunning(sessionId, activeAgent)
    }
  }, [sessionId, activeAgent, picked])
  const pick = useCallback(
    (agent: string) => {
      if (sessionId && activeAgent) {
        setMobileStructuredAgentSwitchPick(sessionId, agent, activeAgent)
      }
    },
    [sessionId, activeAgent]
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
