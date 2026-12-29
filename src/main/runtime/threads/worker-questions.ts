import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  hasUnsettledOrchestrationDispatch,
  isRestoredLineage,
  type AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import {
  pendingRequestIds,
  type ThreadNotificationIdentity,
  type ThreadNotificationSnooze
} from '#shared/notifications/thread-snooze'

type Orchestration = Readonly<Record<string, AgentStatusOrchestrationContext>> | undefined
type WorkerPrompts = NonNullable<ThreadNotificationIdentity['workerPrompts']>

function question(
  row: AgentStatusIpcPayload,
  context: AgentStatusOrchestrationContext | undefined
) {
  return context &&
    (row.state === 'waiting' || row.state === 'blocked') &&
    !isRestoredLineage(context) &&
    hasUnsettledOrchestrationDispatch(context)
    ? { pane: row.paneKey, dispatch: context.dispatchId, prompts: pendingRequestIds(row) }
    : undefined
}

function startedBy(pane: string, orchestration: Orchestration): Set<string> {
  const leads = new Set<string>()
  let lead = orchestration?.[pane]?.parentPaneKey
  while (lead && !leads.has(lead)) {
    leads.add(lead)
    lead = orchestration?.[lead]?.parentPaneKey
  }
  return leads
}

/** What the agents this thread started already ask, so a snooze can wait past it. */
export function workerQuestions(
  lead: string,
  rows: readonly AgentStatusIpcPayload[],
  orchestration: Orchestration
): WorkerPrompts {
  return rows.flatMap((row) => {
    const asked = question(row, orchestration?.[row.paneKey])
    return asked && startedBy(row.paneKey, orchestration).has(lead) ? [asked] : []
  })
}

/** The snoozed threads that an agent they started now asks something new. */
export function threadsAskedByWorker(
  row: AgentStatusIpcPayload,
  orchestration: Orchestration,
  snoozeOf: (pane: string) => ThreadNotificationSnooze | number | undefined
): string[] {
  const asked = question(row, orchestration?.[row.paneKey])
  if (!asked) {
    return []
  }
  return [...startedBy(row.paneKey, orchestration)].filter((lead) => {
    const snooze = snoozeOf(lead)
    if (typeof snooze !== 'object' || 'cleared' in snooze || snooze.until <= Date.now()) {
      return false
    }
    const known = snooze.workerPrompts?.find(
      ({ pane, dispatch }) => pane === asked.pane && dispatch === asked.dispatch
    )
    return known
      ? asked.prompts.some((id) => !known.prompts?.includes(id))
      : row.stateStartedAt > (snooze.setAt ?? Infinity)
  })
}
