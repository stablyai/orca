import { useCallback, useRef, useSyncExternalStore } from 'react'
import type { AgentSessionStatusSummary } from '../../../../../src/shared/agent-session/agent-session-wire'
import { structuredTargetSelectionsEqual } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection } from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { mobileStructuredSessionStatusFeed } from './mobile-structured-session-status-feed'

type HostExecutionArgs = {
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
}

const noSubscription = (): (() => void) => () => {}

// Only trust the host's report while its status-feed capability and transport are live.
function useHostSummaryValue<T>(
  { client, sessionId, enabled }: HostExecutionArgs,
  pick: (summary: AgentSessionStatusSummary | undefined) => T
): T {
  const feed = enabled && client && sessionId ? mobileStructuredSessionStatusFeed(client) : null
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener) : noSubscription()),
    [feed]
  )
  const read = (): T => pick(feed && sessionId ? feed.getSnapshot().get(sessionId) : undefined)
  return useSyncExternalStore(subscribe, read, read)
}

export function useMobileStructuredSessionHostStopping(args: HostExecutionArgs): boolean {
  return useHostSummaryValue(
    args,
    (summary) => summary?.status === 'working' && summary.stopping === true
  )
}

/** The running Claude child's Remote Control link; the summary keeps one object per publication. */
export function useMobileStructuredSessionProviderRemoteControl(
  args: HostExecutionArgs
): AgentSessionStatusSummary['providerRemoteControl'] {
  return useHostSummaryValue(args, (summary) => summary?.providerRemoteControl)
}

/** The chat's saved Remote Control choice; absent follows the host's setting. */
export function useMobileStructuredSessionProviderRemoteControlChoice(
  args: HostExecutionArgs
): AgentSessionStatusSummary['providerRemoteControlChoice'] {
  return useHostSummaryValue(args, (summary) => summary?.providerRemoteControlChoice)
}

export function useMobileStructuredSessionHostExecutionPhase(
  args: HostExecutionArgs
): AgentSessionStatusSummary['hostExecutionPhase'] {
  return useHostSummaryValue(args, (summary) => summary?.hostExecutionPhase)
}

/** The folder the host runs this chat in when it pinned one (a floating chat's, or the workspace
 *  sub-folder a conversation was adopted from). */
export function useMobileStructuredSessionLaunchDirectory(
  args: HostExecutionArgs
): string | undefined {
  return useHostSummaryValue(args, (summary) => summary?.launchDirectory)
}

export const useMobileStructuredSessionHostAgent = (args: HostExecutionArgs): string | null =>
  useHostSummaryValue(args, (s) => s?.agent ?? null)

export function useMobileStructuredSessionStagedTargetSelection(
  args: HostExecutionArgs
): StructuredAgentSessionTargetSelection | null | undefined {
  const cached = useRef<StructuredAgentSessionTargetSelection | null | undefined>(undefined)
  return useHostSummaryValue(args, (s) => {
    const next = s === undefined ? undefined : (s.stagedTargetSelection ?? null)
    const prev = cached.current
    return prev === next ||
      (prev != null && next != null && structuredTargetSelectionsEqual(prev, next))
      ? prev
      : (cached.current = next)
  })
}

export const useMobileStructuredSessionHostContext = (
  args: HostExecutionArgs & { fallbackAgent: string | null }
) => ({
  effectiveAgent: useMobileStructuredSessionHostAgent(args) ?? args.fallbackAgent,
  stagedTargetSelection: useMobileStructuredSessionStagedTargetSelection(args),
  hostStopping: useMobileStructuredSessionHostStopping(args)
})
