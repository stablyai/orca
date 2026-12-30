import {
  childRequestId,
  isWaitingChild,
  pendingRequestIds
} from '#shared/notifications/thread-snooze'
import { agentMainAgentVerdict } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import { shallow } from '@/store/shallow'
import type { SavedThread, SidebarThread, WorkerRequests } from '../thread-record'
import { threadAgentStatus } from '../unified/thread-mark'

const asks = (state: string | null | undefined): boolean =>
  state === 'waiting' || state === 'blocked'

const noAttention = {
  snoozedOver: undefined,
  snoozedPromptIds: undefined,
  snoozedWorkers: undefined,
  snoozedFault: undefined
}

function answeredRequests(thread: SidebarThread) {
  const entry = thread.currentAgentEntry ?? thread.paneEntry
  const children = entry?.children ?? entry?.subagents
  if (
    !children?.length ||
    entry?.restoredUnconfirmed ||
    entry?.subagentObservation === 'unverifiable' ||
    thread.currentAgentState === 'unverifiable'
  ) {
    return undefined
  }
  const cleared = new Set(
    children
      .filter((child) => child.state !== 'unverifiable' && child.state !== 'waiting')
      .map(childRequestId)
  )
  // A waiting child keeps the row's clock pinned through the lead's next request.
  if (
    entry?.mainAgent &&
    !asks(entry.mainAgent.state) &&
    !entry.interactivePrompt &&
    children.some(isWaitingChild)
  ) {
    cleared.add('lead')
  }
  return cleared
}

function unanswered(prior: readonly string[] | undefined, thread: SidebarThread) {
  const cleared = prior?.length && answeredRequests(thread)
  if (!prior || !cleared || !cleared.size) {
    return prior
  }
  const remaining = prior.filter(
    (id) => !cleared.has(id.startsWith('state:') || id.startsWith('terminal:') ? 'lead' : id)
  )
  return remaining.length === prior.length ? prior : remaining
}

export function forgetAnsweredRequests(record: SavedThread, thread: SidebarThread): SavedThread {
  const ids = unanswered(record.snoozedPromptIds, thread)
  return ids === record.snoozedPromptIds ? record : { ...record, snoozedPromptIds: ids }
}

export function pendingThreadRequests(thread: SidebarThread): string[] {
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  return pendingRequestIds(entry, thread.latestTimestamp)
}

export function observedWorkerPrompts(worker?: SidebarThread): string[] | undefined {
  const entry = worker?.currentAgentEntry ?? worker?.paneEntry
  if (
    !worker ||
    !entry ||
    entry.restoredUnconfirmed ||
    worker.currentAgentState === 'unverifiable' ||
    (worker.currentAgentState === null && asks(entry.state))
  ) {
    return undefined
  }
  return asks(worker.currentAgentState) ? pendingThreadRequests(worker) : []
}

// A failed lead and a child waiting for input can share a row. Track both independently.
export function snoozeBaseline(thread: SidebarThread) {
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  const status = threadAgentStatus(
    thread.waitingWorkers ? { ...thread, waitingWorkers: undefined } : thread
  )
  const question = asks(thread.currentAgentState) || asks(status)
  const fault =
    status === 'failed' ||
    status === 'unconfirmed' ||
    entry?.turnFaultId !== undefined ||
    (entry && agentMainAgentVerdict(entry) === 'unconfirmed')
  if (!question && !fault && !thread.waitingWorkerRequests?.length) {
    return noAttention
  }
  const started = entry?.stateStartedAt ?? thread.latestTimestamp
  const ids = question ? pendingThreadRequests(thread) : []
  return {
    snoozedOver: question ? started : undefined,
    snoozedPromptIds: ids.length ? ids : undefined,
    snoozedWorkers: thread.waitingWorkerRequests,
    snoozedFault: fault
      ? (entry?.turnFaultId ?? entry?.turnEndedAt ?? entry?.mainAgent?.stateStartedAt ?? started)
      : undefined
  }
}

export type ObserveWorker = (pane: string) => {
  thread: SidebarThread | undefined
  context: AgentStatusOrchestrationContext | undefined
}

function hasNewWorkerRequest(old: WorkerRequests, item: WorkerRequests): boolean {
  const known = old.prompts
  return (
    old.dispatch !== item.dispatch ||
    (item.approval !== undefined && item.approval > (old.approval ?? -1)) ||
    (item.input !== undefined && item.input > (old.input ?? -1)) ||
    !!(known && item.prompts?.some((id) => !known.includes(id)))
  )
}

export function hasNewWorkerRequests(
  prior: readonly WorkerRequests[] = [],
  pending: readonly WorkerRequests[] = []
): boolean {
  return pending.some((item) => {
    const old = prior.find((known) => known.pane === item.pane)
    return !old || hasNewWorkerRequest(old, item)
  })
}

/** An approval can precede its worker pane. Learn that first prompt, then wake on a change. */
export function reconcileWorkerRequests(
  prior: readonly WorkerRequests[] | undefined,
  pending: readonly WorkerRequests[],
  observe: ObserveWorker
): readonly WorkerRequests[] | null {
  if (!prior) {
    return null
  }
  const byPane = new Map(pending.map((item) => [item.pane, item]))
  let learned: WorkerRequests[] | undefined
  for (const [index, old] of prior.entries()) {
    const item = byPane.get(old.pane)
    if (item && hasNewWorkerRequest(old, item)) {
      return null
    }
    byPane.delete(old.pane)
    const { thread, context } = observe(old.pane)
    const same = context?.dispatchId === old.dispatch
    const categories = same ? context?.attention?.categories : undefined
    if (
      !old.prompts &&
      item?.prompts?.length &&
      categories &&
      !categories.includes('input') &&
      !categories.includes('approval')
    ) {
      return null
    }
    const prompts =
      (same && thread ? unanswered(old.prompts, thread) : old.prompts) ??
      item?.prompts ??
      (same ? observedWorkerPrompts(thread) : undefined)
    // Legacy hosts report only categories. Forget them only on a confirmed answer.
    const input =
      old.input === 0 && categories && !categories.includes('input') ? undefined : old.input
    const approval =
      old.approval === 0 && categories && !categories.includes('approval')
        ? undefined
        : old.approval
    if (prompts !== old.prompts || input !== old.input || approval !== old.approval) {
      learned ??= prior.slice()
      learned[index] = { ...old, prompts, input, approval }
    }
  }
  return byPane.size ? null : (learned ?? prior)
}

export function sameSnoozeBaseline(a: SidebarThread, b: SidebarThread): boolean {
  const before = snoozeBaseline(a)
  const after = snoozeBaseline(b)
  return (
    before.snoozedOver === after.snoozedOver &&
    before.snoozedFault === after.snoozedFault &&
    shallow(before.snoozedPromptIds, after.snoozedPromptIds) &&
    shallow(answeredRequests(a), answeredRequests(b))
  )
}

/** A new question or fault ends a snooze early; finished work never does. */
export function needsUserSince(thread: SidebarThread, record: SavedThread): boolean {
  const { snoozedOver, snoozedPromptIds, snoozedFault } = snoozeBaseline(thread)
  // A saved interruption from an older host gains its turn key when the journal loads.
  const legacyFault =
    typeof record.snoozedFault === 'number' &&
    typeof snoozedFault === 'string' &&
    (thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry)?.mainAgent
      ?.stateStartedAt === record.snoozedFault
  if (snoozedFault !== undefined && snoozedFault !== record.snoozedFault && !legacyFault) {
    return true
  }
  const prior = record.snoozedPromptIds
  if (snoozedPromptIds && prior) {
    return snoozedPromptIds.some((id) => !prior.includes(id))
  }
  // Older chat hosts and some terminal hooks only supply a state clock.
  return snoozedOver !== undefined && snoozedOver !== record.snoozedOver
}
