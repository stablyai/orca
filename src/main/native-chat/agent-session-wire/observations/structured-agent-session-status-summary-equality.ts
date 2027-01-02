import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionBackgroundTasksEqual } from '../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import { isAgentStatusHeldOpenByChildWork } from '../../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { structuredAgentSessionAgentStatus } from '../../../../shared/agent-session/view/structured-agent-session-agent-status'
import { structuredStatusChildrenEqual } from './structured-agent-session-status-child-work'
import { agentSessionForkNamingEqual } from '../../../../shared/agent-session/conversation-naming/agent-session-fork-name'
import { stagedTargetSelectionsEqual } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'

// Compared with ===; add a new plain field here so its changes are published.
const PLAIN_FIELDS = [
  'workspaceId',
  'agent',
  'providerSwitchedAtFence',
  'status',
  'commandOnly',
  'hostExecutionOwned',
  'hostExecutionPhase',
  'rewindBlockedReason',
  'statusStartedAt',
  'attentionTurnAt',
  'personSentAt',
  'latestPrompt',
  'model',
  'fallbackModel',
  'steering',
  'permissionMode',
  'launchPermissionMode',
  'runningPermissionMode',
  'effort',
  'ultracode',
  'fastMode',
  'serviceTier',
  'interactionMode',
  'toolName',
  'toolInput',
  'lastAssistantMessage',
  'launchDirectory',
  'hostProgram',
  'ownLogin',
  'conversationName',
  'conversationNameSource',
  'movedFrom',
  'unused',
  'noPrompt',
  'sleptAt',
  'turnOutcome',
  'interruptedTurnKey',
  'stopping',
  'compacting',
  'retrying',
  'awaitsAnswer',
  'asyncQuestionsSkippedThrough',
  'attentionAsksOnlyQuestions'
] as const satisfies readonly (keyof AgentSessionStatusSummary)[]

const USAGE_LIMIT_CONTINUE_FIELDS = [
  'turnItemId',
  'resetsAt',
  'state',
  'continueAt',
  'switchResetAt',
  'limitedAccount',
  'limitedAccountMethod'
] as const

const USAGE_LIMIT_PICK_FIELDS = [
  'turnItemId',
  'account',
  'accountMethod',
  'spent',
  'autoAt'
] as const

export function structuredStatusSummariesEqual(
  a: AgentSessionStatusSummary,
  b: AgentSessionStatusSummary
): boolean {
  return (
    fieldsEqual(a, b, PLAIN_FIELDS) &&
    publicationTimesEqual(a, b) &&
    a.startingMcpServers?.join('\n') === b.startingMcpServers?.join('\n') &&
    a.replyItemEvents?.join() === b.replyItemEvents?.join() &&
    fieldsEqual(a.usageLimitContinue, b.usageLimitContinue, USAGE_LIMIT_CONTINUE_FIELDS) &&
    fieldsEqual(a.usageLimitPick, b.usageLimitPick, USAGE_LIMIT_PICK_FIELDS) &&
    fieldsEqual(a.usageLimitSwitch, b.usageLimitSwitch, ['turnItemId']) &&
    fieldsEqual(a.restartResume, b.restartResume, ['phase']) &&
    runtimePermissionsEqual(a.runtimePermission, b.runtimePermission) &&
    fieldsEqual(a.namingError, b.namingError, ['message', 'failedAt']) &&
    fieldsEqual(a.awaitsQuestion, b.awaitsQuestion, ['itemId', 'text']) &&
    a.pendingPromptIds?.length === b.pendingPromptIds?.length &&
    (a.pendingPromptIds === b.pendingPromptIds ||
      a.pendingPromptIds?.every((id, i) => id === b.pendingPromptIds?.[i]) === true) &&
    fieldsEqual(a.awaitsApproval, b.awaitsApproval, ['tool', 'input', 'inputIsPlanTitle']) &&
    fieldsEqual(a.awaitsBlockingQuestion, b.awaitsBlockingQuestion, ['text']) &&
    stagedTargetSelectionsEqual(a.stagedTargetSelection, b.stagedTargetSelection) &&
    botLatestRequestsEqual(a.botLatestRequest, b.botLatestRequest) &&
    agentSessionForkNamingEqual(a.forkedFrom, b.forkedFrom) &&
    fieldsEqual(a.movedTo, b.movedTo, ['state', 'installationId', 'sessionId']) &&
    agentSessionBackgroundTasksEqual(a.backgroundTasks, b.backgroundTasks) &&
    structuredStatusChildrenEqual(a.children, b.children) &&
    agentProviderSessionsEqual(undefined, a.providerSession, b.providerSession)
  )
}

/** A missing object equals one whose compared fields are all undefined. */
function fieldsEqual<T extends object>(
  a: T | null | undefined,
  b: T | null | undefined,
  fields: readonly (keyof T)[]
): boolean {
  return fields.every((field) => a?.[field] === b?.[field])
}

/** State clocks affect ranking; undated idle/live-child rows also use publication time as evidence. */
function publicationTimesEqual(
  a: AgentSessionStatusSummary,
  b: AgentSessionStatusSummary
): boolean {
  return (
    a.status !== 'idle' ||
    a.updatedAt === b.updatedAt ||
    (a.statusStartedAt !== undefined && !isIdleHeldOpenByChildWork(b))
  )
}

function runtimePermissionsEqual(
  a: AgentSessionStatusSummary['runtimePermission'],
  b: AgentSessionStatusSummary['runtimePermission']
): boolean {
  return (a === undefined) === (b === undefined) && fieldsEqual(a, b, ['fence', 'mode'])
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
