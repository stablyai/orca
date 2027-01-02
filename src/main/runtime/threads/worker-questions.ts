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
import type { ThreadRow } from '../push/notifications/thread-notification-snoozes'

type Orchestration = Readonly<Record<string, AgentStatusOrchestrationContext>> | undefined
type WorkerPrompts = NonNullable<ThreadNotificationIdentity['workerPrompts']>

/** Restored lineage only nests a row: that chat is a thread of its own again. */
export function isThreadWorker(
  context: Pick<AgentStatusOrchestrationContext, 'restoredParentPaneKey'> | undefined
): boolean {
  return context !== undefined && !isRestoredLineage(context)
}

function question(row: ThreadRow, context: AgentStatusOrchestrationContext | undefined) {
  return context &&
    (row.state === 'waiting' || row.state === 'blocked') &&
    !isRestoredLineage(context) &&
    hasUnsettledOrchestrationDispatch(context)
    ? { pane: row.paneKey, dispatch: context.dispatchId, prompts: pendingRequestIds(row) }
    : undefined
}

/** Up to the first agent whose own dispatch is over: it no longer answers to anyone. */
function startedBy(pane: string, orchestration: Orchestration): Set<string> {
  const leads = new Set<string>()
  let context = orchestration?.[pane]
  while (context && !isRestoredLineage(context) && hasUnsettledOrchestrationDispatch(context)) {
    const lead = context.parentPaneKey
    if (!lead || leads.has(lead)) {
      break
    }
    leads.add(lead)
    context = orchestration?.[lead]
  }
  return leads
}

/** What the agents this thread started already ask, so a snooze can wait past it. */
export function workerQuestions(
  lead: string,
  rows: readonly ThreadRow[],
  orchestration: Orchestration
): WorkerPrompts {
  return rows.flatMap((row) => {
    const asked = question(row, orchestration?.[row.paneKey])
    return asked && startedBy(row.paneKey, orchestration).has(lead) ? [asked] : []
  })
}

/** The snoozed threads that an agent they started now asks something new. */
export function threadsAskedByWorker(
  row: ThreadRow,
  orchestration: Orchestration,
  snoozeOf: (pane: string) => ThreadNotificationSnooze | number | undefined
): { pane: string; revision: number; news: readonly string[] }[] {
  const asked = question(row, orchestration?.[row.paneKey])
  if (!asked) {
    return []
  }
  return [...startedBy(row.paneKey, orchestration)].flatMap((lead) => {
    const snooze = snoozeOf(lead)
    if (typeof snooze !== 'object' || 'cleared' in snooze || snooze.until <= Date.now()) {
      return []
    }
    const known = snooze.workerPrompts?.find(
      ({ pane, dispatch }) => pane === asked.pane && dispatch === asked.dispatch
    )
    const news = known
      ? asked.prompts.filter((id) => !known.prompts?.includes(id))
      : row.stateStartedAt > (snooze.setAt ?? Infinity)
        ? asked.prompts
        : []
    return news.length ? [{ pane: lead, revision: snooze.revision, news }] : []
  })
}
