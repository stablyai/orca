import { agentProviderSessionsEqual } from '../../../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import { chatPromptIds } from '#shared/notifications/thread-snooze'
import {
  agentChildWorkProjectionCandidateFromBackgroundTask,
  projectAgentChildWorkLegacySubagents
} from '../../../../../../shared/agent-status/child-work/agent-status-child-work-projection'
import {
  continueMainAgentStatus,
  isAgentStatusHeldOpenByChildWork,
  mainAgentTurnInterrupted
} from '../../../../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import type { AgentChildWorkView } from '../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import {
  agentChildWorkViewsEqual,
  decodeAgentChildWorkViews
} from '../../../../../../shared/agent-status/child-work/agent-status-child-work-view-wire'
import {
  agentSubagentsEqual,
  type AgentSubagentSnapshot
} from '../../../../../../shared/agent-status/contracts/agent-status-subagent-snapshot'
import { mainAgentStatusEqual } from '../../../../../../shared/agent-status/lifecycle/main-agent-status'
import { structuredChildWorkLegacySubagents } from '../../../../../../shared/agent-session/background-tasks/structured-agent-session-child-work-legacy'
import { structuredAgentSessionAgentStatus } from '../../../../../../shared/agent-session/view/structured-agent-session-agent-status'
import {
  structuredAgentSessionDatedMainAgent,
  structuredAgentSessionRowStateStartedAt
} from '../../../../../../shared/agent-session/view/structured-agent-session-status-started-at'
import { agentMainAgentVerdict } from '../../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentStatusBatchTransaction } from '@/store/slices/agent-status/contracts/agent-status-contract'
import { shallow } from '@/store/shallow'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentMainAgentStatus } from '../../../../../../shared/agent-status/lifecycle/main-agent-status'
import type {
  AgentStatusEntry,
  AgentType
} from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { AppState } from '@/store/types'

/** Copy modern child views verbatim; convert legacy host task lists and retain the legacy live-agent roster. */
function childWorkFor(summary: AgentSessionStatusSummary): {
  children?: AgentChildWorkView[]
  subagents?: AgentSubagentSnapshot[]
} {
  const children = decodeAgentChildWorkViews(summary.children)
  if (children) {
    const subagents = structuredChildWorkLegacySubagents(children, summary.agent)
    return { children, ...(subagents ? { subagents } : {}) }
  }
  const subagents = summary.backgroundTasks
    ? projectAgentChildWorkLegacySubagents(
        summary.backgroundTasks.map(agentChildWorkProjectionCandidateFromBackgroundTask)
      )
    : undefined
  return subagents ? { subagents } : {}
}

/** Refused creates leave no host session, so publish their launch failure like host-reported start failures. */
function projectFailedStart(
  transaction: AgentStatusBatchTransaction,
  tab: StructuredTab,
  paneKey: string,
  failedAt: number
): void {
  const store = transaction.getState()
  const current = store.agentStatusByPaneKey.get(paneKey)
  const mirroredFromHostId = rowMirroredFromHostId(store, tab, current)
  if (
    current?.state === 'done' &&
    agentMainAgentVerdict(current) === 'failure' &&
    current.updatedAt === failedAt &&
    current.stateStartedAt === failedAt &&
    current.agentType === tab.agentSessionAgent &&
    current.terminalTitle === tab.label &&
    current.tabId === tab.id &&
    current.worktreeId === tab.worktreeId &&
    current.mirroredFromHostId === mirroredFromHostId
  ) {
    return
  }
  const { state, mainAgent } = structuredAgentSessionAgentStatus({
    status: 'idle',
    turnOutcome: 'failure'
  })
  transaction.apply({
    paneKey,
    payload: {
      state,
      mainAgent: { ...mainAgent, stateStartedAt: failedAt },
      interrupted: false,
      prompt: '',
      agentType: tab.agentSessionAgent,
      sessionBoundary: false
    },
    terminalTitle: tab.label,
    // Keep failure dating across restart, replacing even newer pane rows without refreshing its age.
    timing: { updatedAt: failedAt, allowOlderTimestamp: true, stateStartedAt: failedAt },
    routing: {
      tabId: tab.id,
      worktreeId: tab.worktreeId,
      mirroredFromHostId: mirroredFromHostId ?? null
    },
    metadata: { terminalResumeEligible: false }
  })
}

/** A chat's tab is its conversation's, so a row outlives the tab: the host it was stamped with stays on the row. */
function rowMirroredFromHostId(
  store: AppState,
  tab: StructuredTab,
  current: AgentStatusEntry | undefined
): ExecutionHostId | undefined {
  const owner = structuredAgentSessionOwnerForTab(store, tab)
  if (owner === LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  return owner ?? current?.mirroredFromHostId
}

/** Match host continuity: monitoring/working labels are distinct states and must restart their own clocks.
 *  An opened row keeps its first clock; the host dates every republish of an empty journal with now(). */
function keptRowStateStartedAt(
  current: AgentStatusEntry | undefined,
  desired: Pick<AgentStatusEntry, 'state' | 'workingMode' | 'sessionBoundary'>
): number | undefined {
  if (!current) {
    return undefined
  }
  const keeps = desired.sessionBoundary
    ? current.sessionBoundary === true
    : desired.state !== 'done' &&
      current.state === desired.state &&
      current.workingMode === desired.workingMode
  return keeps ? current.stateStartedAt : undefined
}

/** Shared summary-to-status mapping used by both the live status bridge and popped-out bot feed readers. */
export function projectStructuredSessionSummaryFields(
  summary: AgentSessionStatusSummary,
  fallbackAgent: AgentType | undefined,
  observation: 'live' | 'unverifiable',
  currentMainAgent?: AgentMainAgentStatus
) {
  // Before its first request a chat reads as a TUI after SessionStart: an idle session boundary, not a finished turn.
  const opened = !summary.status
  const { children, subagents } = childWorkFor(summary)
  // Shared with `worktree ps`, so the CLI and this row cannot disagree about one session.
  const agentStatus = structuredAgentSessionAgentStatus({
    status: summary.status ?? 'idle',
    childWork: children ?? summary.backgroundTasks,
    turnOutcome: summary.turnOutcome,
    ...(summary.stopping ? { stopping: summary.stopping } : {}),
    ...(summary.awaitsAnswer ? { awaitsAnswer: summary.awaitsAnswer } : {}),
    ...(summary.attentionAsksOnlyQuestions
      ? { attentionAsksOnlyQuestions: summary.attentionAsksOnlyQuestions }
      : {})
  })
  // Same continuity rule as the host ingest, on the main agent's own clock.
  const mainAgent = continueMainAgentStatus(
    currentMainAgent,
    structuredAgentSessionDatedMainAgent(agentStatus.mainAgent, summary),
    summary.updatedAt
  )
  const effectiveAgent = summary.agent || fallbackAgent
  const pendingPromptIds = chatPromptIds(summary)
  const fault =
    summary.turnOutcome === 'failure' ||
    summary.turnOutcome === 'unconfirmed' ||
    summary.turnOutcome === 'interruption'
  return {
    state: agentStatus.state,
    ...(agentStatus.workingMode ? { workingMode: agentStatus.workingMode } : {}),
    ...(summary.commandOnly ? { commandOnly: true as const } : {}),
    mainAgent,
    // Derived from `mainAgent`, so the equality below needs no second check of it.
    interrupted: mainAgentTurnInterrupted(mainAgent),
    prompt: summary.latestPrompt,
    ...(summary.personSentAt !== undefined ? { personSentAt: summary.personSentAt } : {}),
    ...(pendingPromptIds && { pendingPromptIds }),
    ...(fault && {
      turnFaultId:
        summary.turnOutcome === 'interruption'
          ? (summary.interruptedTurnKey ?? summary.statusStartedAt ?? mainAgent.stateStartedAt)
          : (summary.statusStartedAt ?? summary.updatedAt)
    }),
    agentType: effectiveAgent,
    // Project host journal model, live tool and settled reply fields as hook rows do.
    ...(summary.model ? { model: summary.model } : {}),
    ...(summary.toolName ? { toolName: summary.toolName } : {}),
    ...(summary.toolInput ? { toolInput: summary.toolInput } : {}),
    ...(summary.lastAssistantMessage ? { lastAssistantMessage: summary.lastAssistantMessage } : {}),
    ...(agentStatus.state === 'done' && summary.attentionTurnAt !== undefined
      ? { attentionTurnAt: summary.attentionTurnAt }
      : {}),
    ...(subagents ? { subagents } : {}),
    ...(children ? { children } : {}),
    ...(subagents || children ? { subagentObservation: observation } : {}),
    sessionBoundary: opened
  } as const
}

export function projectStatus(
  transaction: AgentStatusBatchTransaction,
  tab: StructuredTab,
  summary: AgentSessionStatusSummary | null,
  observation: 'live' | 'unverifiable',
  launchFailedAt: number | null
): void {
  const paneKey = chatPaneKey(tab.entityId)
  const store = transaction.getState()
  if (!summary?.status && launchFailedAt !== null) {
    projectFailedStart(transaction, tab, paneKey, launchFailedAt)
    return
  }
  if (!summary) {
    if (store.agentStatusByPaneKey.get(paneKey)) {
      store.removeAgentStatus(paneKey)
    }
    return
  }
  const current = store.agentStatusByPaneKey.get(paneKey)
  const mirroredFromHostId = rowMirroredFromHostId(store, tab, current)
  const desired = projectStructuredSessionSummaryFields(
    summary,
    tab.agentSessionAgent,
    observation,
    current?.mainAgent
  )
  const { subagents, children, agentType: effectiveAgent } = desired
  if (
    current?.state === desired.state &&
    current.workingMode === desired.workingMode &&
    current.commandOnly === desired.commandOnly &&
    mainAgentStatusEqual(current.mainAgent, desired.mainAgent) &&
    current.prompt === desired.prompt &&
    current.personSentAt === summary.personSentAt &&
    shallow(current.pendingPromptIds, desired.pendingPromptIds) &&
    current.turnFaultId === desired.turnFaultId &&
    current.agentType === desired.agentType &&
    // A row keeps the last model it was told about, so only a reported one can differ.
    (summary.model === undefined || current.model === summary.model) &&
    current.toolName === summary.toolName &&
    current.toolInput === summary.toolInput &&
    current.lastAssistantMessage === summary.lastAssistantMessage &&
    current.attentionTurnAt === desired.attentionTurnAt &&
    agentSubagentsEqual(current.subagents, subagents) &&
    agentChildWorkViewsEqual(current.children, children) &&
    current.subagentObservation === desired.subagentObservation &&
    current.sessionBoundary === desired.sessionBoundary &&
    current.updatedAt === summary.updatedAt &&
    current.terminalTitle === tab.label &&
    current.tabId === tab.id &&
    current.worktreeId === tab.worktreeId &&
    current.terminalResumeEligible === false &&
    current.structuredHostOwned === summary.hostExecutionOwned &&
    current.mirroredFromHostId === mirroredFromHostId &&
    agentProviderSessionsEqual(effectiveAgent, current.providerSession, summary.providerSession)
  ) {
    return
  }
  transaction.apply({
    paneKey,
    payload: desired,
    terminalTitle: tab.label,
    timing: {
      updatedAt: summary.updatedAt,
      // This ordered host feed can correct a legacy publication clock after upgrade.
      allowOlderTimestamp: true,
      stateStartedAt:
        structuredAgentSessionRowStateStartedAt(desired, summary) ??
        keptRowStateStartedAt(current, desired) ??
        summary.updatedAt,
      // Child-only work outlives the lead’s journal clock; date its evidence by local observation, as host ingest does.
      evidenceObservedAt: isAgentStatusHeldOpenByChildWork(desired) ? Date.now() : summary.updatedAt
    },
    routing: {
      tabId: tab.id,
      worktreeId: tab.worktreeId,
      mirroredFromHostId: mirroredFromHostId ?? null
    },
    metadata: {
      ...(summary.providerSession ? { providerSession: summary.providerSession } : {}),
      terminalResumeEligible: false,
      ...(summary.hostExecutionOwned ? { structuredHostOwned: true as const } : {})
    }
  })
}
