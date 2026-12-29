import { terminalRequestId } from '#shared/notifications/thread-snooze'
import { agentMainAgentVerdict } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentSubagentSnapshot } from '#shared/agent-status/contracts/agent-status-subagent-snapshot'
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

function childRequest(child: AgentChildWorkView | AgentSubagentSnapshot): string {
  const key =
    'invocation' in child
      ? [child.id, child.invocation.invocationId, child.invocation.generation]
      : [child.id, child.startedAt]
  return `child:${JSON.stringify(key)}`
}

function answeredChildren(thread: SidebarThread) {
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
  return new Set(
    children
      .filter((child) => child.state !== 'unverifiable' && child.state !== 'waiting')
      .map(childRequest)
  )
}

/** A child can answer and ask again in the same invocation, even while a sibling keeps waiting. */
function unanswered(prior: readonly string[] | undefined, thread: SidebarThread) {
  const cleared = prior?.length && answeredChildren(thread)
  if (!prior || !cleared || !cleared.size) {
    return prior
  }
  const remaining = prior.filter((id) => !cleared.has(id))
  return remaining.length === prior.length ? prior : remaining
}

export function forgetAnsweredChildren(record: SavedThread, thread: SidebarThread): SavedThread {
  const ids = unanswered(record.snoozedPromptIds, thread)
  return ids === record.snoozedPromptIds ? record : { ...record, snoozedPromptIds: ids }
}

export function pendingThreadRequests(thread: SidebarThread): string[] {
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  const ids = entry?.pendingPromptIds?.map((id) => `chat:${id}`) ?? []
  if (entry?.interactivePrompt) {
    ids.push(terminalRequestId(entry.stateStartedAt, entry.interactivePrompt))
  }
  for (const child of entry?.children ?? entry?.subagents ?? []) {
    if (child.state !== 'waiting') {
      continue
    }
    if (!('membership' in child) || child.membership === 'live') {
      ids.push(childRequest(child))
    }
  }
  if (
    !ids.length ||
    (asks(entry?.mainAgent?.state) && !entry?.pendingPromptIds && !entry?.interactivePrompt)
  ) {
    ids.push(
      terminalRequestId(
        entry?.mainAgent?.stateStartedAt ?? entry?.stateStartedAt ?? thread.latestTimestamp
      )
    )
  }
  return ids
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
    entry?.turnFaultAt !== undefined ||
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
      ? (entry?.turnFaultAt ?? entry?.turnEndedAt ?? entry?.mainAgent?.stateStartedAt ?? started)
      : undefined
  }
}

export type ObserveWorker = (pane: string) => {
  thread: SidebarThread | undefined
  context: AgentStatusOrchestrationContext | undefined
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
    if (
      item &&
      (old.dispatch !== item.dispatch ||
        (item.approval !== undefined && item.approval > (old.approval ?? -1)) ||
        (item.input !== undefined && item.input > (old.input ?? -1)) ||
        (old.prompts && item.prompts?.some((id) => !old.prompts?.includes(id))))
    ) {
      return null
    }
    byPane.delete(old.pane)
    const { thread, context } = observe(old.pane)
    const same = context?.dispatchId === old.dispatch
    const prompts =
      (same && thread ? unanswered(old.prompts, thread) : old.prompts) ??
      item?.prompts ??
      (same ? observedWorkerPrompts(thread) : undefined)
    // Legacy hosts report only categories. Forget them only on a confirmed answer.
    const categories = same ? context?.attention?.categories : undefined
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
    shallow(answeredChildren(a), answeredChildren(b))
  )
}

/** A new question or fault ends a snooze early; finished work never does. */
export function needsUserSince(thread: SidebarThread, record: SavedThread): boolean {
  const { snoozedOver, snoozedPromptIds, snoozedFault } = snoozeBaseline(thread)
  if (snoozedFault !== undefined && snoozedFault !== record.snoozedFault) {
    return true
  }
  const prior = record.snoozedPromptIds
  if (snoozedPromptIds && prior) {
    return snoozedPromptIds.some((id) => !prior.includes(id))
  }
  // Older chat hosts and some terminal hooks only supply a state clock.
  return snoozedOver !== undefined && snoozedOver !== record.snoozedOver
}
