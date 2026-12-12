import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RunRow } from '../../../../orchestration/db/orchestration-records'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { structuredSessionMailCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { chatAssigneeSessionId } from '../../../../orchestration/workers/lifecycle/chat-assignee'
import type { workerStartOptionsLaunch } from '../../../../orchestration/workers/launch/worker-launch-observation'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import type { AgentStatusState } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { FleetAgentStatusEvidence } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { OrchestrationFleetWorker } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { isStructuredWorkerHandle } from '../../../../../../shared/orchestration/workers/structured-worker-handle'
import { abbreviateOrchestrationText } from '../../../../../../shared/orchestration/orchestration-task-summary'
import type {
  OrchestrationOverviewSession,
  OrchestrationOverviewState
} from '../../../../../../shared/orchestration/overview/orchestration-overview'

export type LiveFacts = Pick<
  OrchestrationOverviewSession,
  'agent' | 'state' | 'prompt' | 'effectiveModel' | 'effectiveEffort' | 'lastActivityAt'
>

export type WorkerLaunchFacts = ReturnType<typeof workerStartOptionsLaunch>

const NO_FACTS: LiveFacts = {
  agent: null,
  state: 'unknown',
  prompt: null,
  effectiveModel: null,
  effectiveEffort: null,
  lastActivityAt: null
}

const ACTIVITY_STATE: Record<AgentStatusState | 'unknown', OrchestrationOverviewState> = {
  working: 'working',
  blocked: 'blocked_on_prompt',
  waiting: 'blocked_on_prompt',
  done: 'idle',
  unknown: 'unknown'
}

export async function workerFacts(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  projection: OrchestrationFleetWorker,
  identity: { handle: string | null; orcaSessionId: string | null },
  launch: WorkerLaunchFacts | null
): Promise<LiveFacts> {
  const failed = projection.outcome === 'failed'
  const observed: LiveFacts = {
    agent: projection.provider?.id ?? null,
    state: ACTIVITY_STATE[projection.stage.activity],
    prompt: null,
    effectiveModel: projection.provider?.model ?? null,
    effectiveEffort: null,
    lastActivityAt: isoTime(projection.evidence.lastObservedAt)
  }
  if (projection.liveness.verdict === 'exited') {
    return withLaunch({ ...observed, state: failed ? 'error' : 'stopped' }, launch)
  }
  const chatSessionId =
    chatAssigneeSessionId(identity.handle) ??
    (isStructuredWorkerHandle(identity.handle) ? identity.orcaSessionId : null)
  const chat = chatSessionId ? readChatSummary(db, chatSessionId) : undefined
  const facts =
    typeof chat === 'object'
      ? liveChatFacts(chat, launch)
      : withLaunch(
          chatSessionId
            ? observed
            : await terminalPromptFacts(runtime, observed, projection, identity.handle),
          launch
        )
  return facts.state === 'idle' && failed ? { ...facts, state: 'error' } : facts
}

function withLaunch(facts: LiveFacts, launch: WorkerLaunchFacts | null): LiveFacts {
  return {
    ...facts,
    agent: facts.agent ?? launch?.agent ?? null,
    effectiveModel: facts.effectiveModel ?? launch?.model ?? null,
    effectiveEffort: facts.effectiveEffort ?? launch?.effort ?? null
  }
}

/** Saved chat options are current (no effort = the agent's default); launch facts end at an agent switch. */
function liveChatFacts(
  summary: AgentSessionStatusSummary,
  launch: WorkerLaunchFacts | null
): LiveFacts {
  const facts = chatFacts(summary)
  const launched = launch?.agent === summary.agent ? launch.model : null
  return { ...facts, effectiveModel: facts.effectiveModel ?? launched }
}

async function terminalPromptFacts(
  runtime: OrcaRuntimeService,
  observed: LiveFacts,
  projection: OrchestrationFleetWorker,
  handle: string | null
): Promise<LiveFacts> {
  const wait =
    handle && projection.liveness.verdict === 'live'
      ? await runtime.getTerminalInteractiveWait(handle)
      : undefined
  return wait ? { ...observed, state: 'blocked_on_prompt', prompt: wait.reason ?? null } : observed
}

export async function coordinatorFacts(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  run: RunRow,
  statusByPane: ReadonlyMap<string, FleetAgentStatusEvidence>
): Promise<LiveFacts> {
  const orcaSessionId = currentRunCoordinatorOrcaSessionId(run)
  return orcaSessionId
    ? chatCoordinatorFacts(db, orcaSessionId, statusByPane)
    : terminalCoordinatorFacts(runtime, run, statusByPane)
}

function chatCoordinatorFacts(
  db: OrchestrationDb,
  orcaSessionId: string,
  statusByPane: ReadonlyMap<string, FleetAgentStatusEvidence>
): LiveFacts {
  const chat = readChatSummary(db, orcaSessionId)
  if (chat === 'elsewhere') {
    return { ...NO_FACTS, state: 'stopped' }
  }
  // An unreadable /clear successor never proves the conversation ended.
  if (chat === 'unverifiable') {
    return NO_FACTS
  }
  return chat
    ? chatFacts(chat)
    : statusFacts(statusByPane.get(chatPaneKey(orcaSessionId)), undefined)
}

async function terminalCoordinatorFacts(
  runtime: OrcaRuntimeService,
  run: RunRow,
  statusByPane: ReadonlyMap<string, FleetAgentStatusEvidence>
): Promise<LiveFacts> {
  const paneKey = run.coordinator_pane_key
  const handle = paneKey ? runtime.getTerminalHandleForPaneKey(paneKey) : null
  if (!paneKey || !handle) {
    return { ...NO_FACTS, state: run.coordinator_handle ? 'stopped' : 'unknown' }
  }
  const evidence = statusByPane.get(paneKey)
  // Hook rows bound to no current terminal describe an earlier process in this pane.
  const bound = evidence?.binding.kind === 'unresolved' ? undefined : evidence
  return statusFacts(bound, await runtime.getTerminalInteractiveWait(handle))
}

function readChatSummary(
  db: OrchestrationDb,
  orcaSessionId: string
): AgentSessionStatusSummary | 'elsewhere' | 'unverifiable' | undefined {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return undefined
  }
  const custody = structuredSessionMailCustody(orcaSessionId, db)
  return typeof custody === 'object' ? host.readStatusSummary(custody.sessionId) : custody
}

function chatFacts(summary: AgentSessionStatusSummary): LiveFacts {
  const state = chatState(summary)
  const approval = summary.awaitsApproval
  const prompt =
    summary.awaitsBlockingQuestion?.text ??
    (approval ? [approval.tool, approval.input].filter(Boolean).join(' ') : null)
  return {
    agent: summary.agent,
    state,
    prompt: state === 'blocked_on_prompt' && prompt ? abbreviateOrchestrationText(prompt) : null,
    effectiveModel: summary.model ?? summary.reportedModel ?? null,
    effectiveEffort: summary.effort ?? null,
    lastActivityAt: isoTime(summary.updatedAt)
  }
}

function chatState(summary: AgentSessionStatusSummary): OrchestrationOverviewState {
  if (summary.status === 'attention') {
    return 'blocked_on_prompt'
  }
  if (summary.status === 'working') {
    return 'working'
  }
  return summary.turnOutcome === 'failure' ? 'error' : 'idle'
}

function statusFacts(
  evidence: FleetAgentStatusEvidence | undefined,
  wait: { reason?: string } | null | undefined
): LiveFacts {
  const activity = evidence?.activity
  // A restored row keeps its identity but proves no current state; only the live probe can.
  const confirmed = activity && !activity.restoredUnconfirmed && !activity.providerSessionOnly
  return {
    agent: activity?.agentType ?? null,
    state: wait ? 'blocked_on_prompt' : confirmed ? ACTIVITY_STATE[activity.state] : 'unknown',
    prompt: wait?.reason ?? null,
    effectiveModel: activity?.model ?? null,
    effectiveEffort: null,
    lastActivityAt: isoTime(evidence?.clock.at)
  }
}

function isoTime(ms: number | null | undefined): string | null {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null
}
