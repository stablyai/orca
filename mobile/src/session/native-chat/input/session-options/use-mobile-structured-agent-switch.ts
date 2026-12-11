import { useCallback, useMemo } from 'react'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  setMobileStructuredAgentSwitchPick,
  useMobileStructuredAgentSwitchPick
} from '../../agent-session/mobile-structured-agent-switch-picks'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import type { MobileNativeChatAgentSwitch } from './MobileNativeChatAgentSwitchList'

/** The options sheet's Agent control; null until released and the chat's host takes a switch. */
export function useMobileStructuredAgentSwitch(args: {
  enabled: boolean
  sessionId: string | null
  activeAgent: string | null
  client: RpcClient | null
  connState: ConnectionState
  hostId: string
  worktreeId: string
}): MobileNativeChatAgentSwitch | null {
  const { enabled, sessionId, activeAgent, client, connState, hostId, worktreeId } = args
  const supported =
    enabled && isAgentSessionProviderSwitchReleased() && sessionId !== null && !!activeAgent
  const picked = useMobileStructuredAgentSwitchPick(supported ? sessionId : null)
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
            client,
            connState,
            hostId,
            worktreeId
          }
        : null,
    [supported, activeAgent, picked, pick, client, connState, hostId, worktreeId]
  )
}
