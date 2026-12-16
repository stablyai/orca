import { useMemo } from 'react'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { agentHostName } from '../../../../../../shared/agent-launch/catalog/agent-host-name'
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
  onOpenReply,
  onScrollMessageToTop,
  onRevealDiff
}: NativeChatTranscriptRowContextInput): NativeChatTranscriptRowContext {
  const actionablePromptIds = hostWork?.actionablePromptIds
  return useMemo<NativeChatTranscriptRowContext>(
    () => ({
      turnBot,
      agentName: structuredAgentLabel(agent),
      hostAgentName: agentHostName(agent),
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
      onOpenReply,
      onScrollMessageToTop,
      onRevealDiff
    }),
    [
      agent,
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
      onOpenReply,
      onToggleExpandedTurn
    ]
  )
}
