import { useMemo } from 'react'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { agentHostName } from '#shared/agent-launch/catalog/agent-host-name'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatTranscriptRowContext } from '../../messages/rows/NativeChatTranscriptRow'
import type { StructuredAgentSessionHostWork } from '../../session/structured/use-structured-agent-session-transport-state'

type NativeChatTranscriptRowContextInput = Omit<
  NativeChatTranscriptRowContext,
  | 'agentName'
  | 'hostAgentName'
  | 'actionablePromptIds'
  | 'timedRows'
  | 'heldTextSession'
  | 'savesAsRepliesGrow'
> & {
  session: Pick<NativeChatLiveSession, 'agent' | 'sessionId'>
  hostWork: StructuredAgentSessionHostWork | undefined
}

export function useNativeChatTranscriptRowContext({
  session: { agent, sessionId },
  executionHostId,
  turnBot,
  hostWork,
  expandSignal,
  revealedDiff,
  taskListPredecessors,
  expandedTurnIds,
  latestTurnKey,
  deliveryNotices,
  runtimeContext,
  structuredAttachments,
  onToggleExpandedTurn,
  onOpenSubagent,
  onScrollMessageToTop,
  onRevealDiff
}: NativeChatTranscriptRowContextInput): NativeChatTranscriptRowContext {
  const agentsVersion = useHostStructuredAgentsVersion()
  const actionablePromptIds = hostWork?.actionablePromptIds
  const resolvedExecutionHostId =
    executionHostId ?? (runtimeContext ? getRuntimeTargetHostId(runtimeContext.target) : undefined)
  const agentName = recomputeOn([agentsVersion], () =>
    structuredAgentLabel(agent, resolvedExecutionHostId)
  )
  return useMemo<NativeChatTranscriptRowContext>(
    () => ({
      turnBot,
      agentName,
      hostAgentName: agentHostName(agent),
      executionHostId: resolvedExecutionHostId,
      heldTextSession: sessionId ?? undefined,
      savesAsRepliesGrow: agent === 'claude' || agent === 'codex',
      actionablePromptIds,
      expandSignal,
      revealedDiff,
      taskListPredecessors,
      expandedTurnIds,
      latestTurnKey,
      deliveryNotices,
      runtimeContext,
      structuredAttachments,
      onToggleExpandedTurn,
      onOpenSubagent,
      onScrollMessageToTop,
      onRevealDiff
    }),
    [
      agent,
      agentName,
      resolvedExecutionHostId,
      sessionId,
      turnBot,
      actionablePromptIds,
      expandSignal,
      expandedTurnIds,
      latestTurnKey,
      deliveryNotices,
      onRevealDiff,
      revealedDiff,
      runtimeContext,
      structuredAttachments,
      onScrollMessageToTop,
      taskListPredecessors,
      onOpenSubagent,
      onToggleExpandedTurn
    ]
  )
}
