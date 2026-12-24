import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionBackgroundTasksEqual } from '../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import { isAgentStatusHeldOpenByChildWork } from '../../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { structuredAgentSessionAgentStatus } from '../../../../shared/agent-session/view/structured-agent-session-agent-status'
import { structuredStatusChildrenEqual } from './structured-agent-session-status-child-work'
import { agentSessionForkNamingEqual } from '../../../../shared/agent-session/conversation-naming/agent-session-fork-name'
import { stagedTargetSelectionsEqual } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'

export function structuredStatusSummariesEqual(
  a: AgentSessionStatusSummary,
  b: AgentSessionStatusSummary
): boolean {
  return (
    a.workspaceId === b.workspaceId &&
    a.usageLimitContinue?.turnItemId === b.usageLimitContinue?.turnItemId &&
    a.usageLimitContinue?.resetsAt === b.usageLimitContinue?.resetsAt &&
    a.usageLimitContinue?.state === b.usageLimitContinue?.state &&
    a.usageLimitContinue?.continueAt === b.usageLimitContinue?.continueAt &&
    a.usageLimitContinue?.switchResetAt === b.usageLimitContinue?.switchResetAt &&
    a.usageLimitContinue?.limitedAccount === b.usageLimitContinue?.limitedAccount &&
    a.usageLimitContinue?.limitedAccountMethod === b.usageLimitContinue?.limitedAccountMethod &&
    a.agent === b.agent &&
    a.status === b.status &&
    a.commandOnly === b.commandOnly &&
    a.hostExecutionOwned === b.hostExecutionOwned &&
    a.hostExecutionPhase === b.hostExecutionPhase &&
    a.startingMcpServers?.join('\n') === b.startingMcpServers?.join('\n') &&
    a.restartResume?.phase === b.restartResume?.phase &&
    a.usageLimitSwitch?.turnItemId === b.usageLimitSwitch?.turnItemId &&
    a.usageLimitSwitchReason?.turnItemId === b.usageLimitSwitchReason?.turnItemId &&
    a.usageLimitSwitchReason?.reason === b.usageLimitSwitchReason?.reason &&
    a.rewindBlockedReason === b.rewindBlockedReason &&
    // State clocks affect ranking; undated idle/live-child rows also use publication time as evidence.
    a.statusStartedAt === b.statusStartedAt &&
    (a.status !== 'idle' ||
      a.updatedAt === b.updatedAt ||
      (a.statusStartedAt !== undefined && !isIdleHeldOpenByChildWork(b))) &&
    a.latestPrompt === b.latestPrompt &&
    a.model === b.model &&
    a.fallbackModel === b.fallbackModel &&
    a.steering === b.steering &&
    a.permissionMode === b.permissionMode &&
    a.launchPermissionMode === b.launchPermissionMode &&
    a.runningPermissionMode === b.runningPermissionMode &&
    a.runtimePermission?.fence === b.runtimePermission?.fence &&
    a.runtimePermission?.mode === b.runtimePermission?.mode &&
    (a.runtimePermission === undefined) === (b.runtimePermission === undefined) &&
    a.effort === b.effort &&
    a.fastMode === b.fastMode &&
    a.serviceTier === b.serviceTier &&
    a.interactionMode === b.interactionMode &&
    stagedTargetSelectionsEqual(a.stagedTargetSelection, b.stagedTargetSelection) &&
    a.toolName === b.toolName &&
    a.toolInput === b.toolInput &&
    a.lastAssistantMessage === b.lastAssistantMessage &&
    botLatestRequestsEqual(a.botLatestRequest, b.botLatestRequest) &&
    a.launchDirectory === b.launchDirectory &&
    a.hostProgram === b.hostProgram &&
    a.ownLogin === b.ownLogin &&
    a.conversationName === b.conversationName &&
    a.conversationNameSource === b.conversationNameSource &&
    agentSessionForkNamingEqual(a.forkedFrom, b.forkedFrom) &&
    a.sleptAt === b.sleptAt &&
    a.namingError?.message === b.namingError?.message &&
    a.namingError?.failedAt === b.namingError?.failedAt &&
    a.turnOutcome === b.turnOutcome &&
    a.stopping === b.stopping &&
    a.compacting === b.compacting &&
    a.replyItemEvents?.join() === b.replyItemEvents?.join() &&
    a.awaitsAnswer === b.awaitsAnswer &&
    a.awaitsQuestion?.itemId === b.awaitsQuestion?.itemId &&
    a.awaitsQuestion?.text === b.awaitsQuestion?.text &&
    a.asyncQuestionsSkippedThrough === b.asyncQuestionsSkippedThrough &&
    a.awaitsApproval?.tool === b.awaitsApproval?.tool &&
    a.awaitsApproval?.input === b.awaitsApproval?.input &&
    a.awaitsBlockingQuestion?.text === b.awaitsBlockingQuestion?.text &&
    a.attentionAsksOnlyQuestions === b.attentionAsksOnlyQuestions &&
    agentSessionBackgroundTasksEqual(a.backgroundTasks, b.backgroundTasks) &&
    structuredStatusChildrenEqual(a.children, b.children) &&
    agentProviderSessionsEqual(undefined, a.providerSession, b.providerSession)
  )
}

function isIdleHeldOpenByChildWork(summary: AgentSessionStatusSummary): boolean {
  return (
    summary.status === 'idle' &&
    isAgentStatusHeldOpenByChildWork(
      structuredAgentSessionAgentStatus({
        status: summary.status,
        childWork: summary.children ?? summary.backgroundTasks,
        turnOutcome: summary.turnOutcome
      })
    )
  )
}

export function permissionReportOnly(
  previous: AgentSessionStatusSummary | undefined,
  summary: AgentSessionStatusSummary
): boolean {
  return Boolean(
    previous &&
    structuredStatusSummariesEqual(
      // A switch-line-only change is for clients alone, like a permission report.
      {
        ...previous,
        runtimePermission: summary.runtimePermission,
        usageLimitSwitch: summary.usageLimitSwitch,
        usageLimitSwitchReason: summary.usageLimitSwitchReason,
        steering: summary.steering
      },
      summary
    )
  )
}

function botLatestRequestsEqual(
  a: AgentSessionStatusSummary['botLatestRequest'],
  b: AgentSessionStatusSummary['botLatestRequest']
): boolean {
  if (!a || !b) {
    return a === b
  }
  return a.from === 'automation'
    ? b.from === 'automation' && a.name === b.name
    : b.from === 'person' && a.text === b.text && a.name === b.name
}
