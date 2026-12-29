import type { AgentTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import {
  isQuietThreadFinish,
  workerPromptMatch,
  type ThreadNotification,
  type ThreadNotificationIdentity
} from '#shared/notifications/thread-snooze'
import type { SavedThread, WorkerRequests } from '../thread-record'
import { useUnifiedThreads, type UnifiedThreads } from '../unified/unified-threads-store'

type FinishIdentity = Pick<SavedThread, 'workspace'> & {
  requests?: readonly string[]
  faultAt?: number
  dispatch?: string
  promptAt?: number
} & Partial<
    Pick<SavedThread, 'host' | 'agent' | 'provider' | 'sentAt' | 'promptId' | 'promptInteractionId'>
  >

export function notificationIdentity(record: SavedThread): ThreadNotificationIdentity {
  return {
    sentAt: record.sentAt ?? record.promptAt ?? record.at,
    promptId: record.promptId,
    promptAt: record.promptAt,
    promptInteractionId: record.promptInteractionId,
    agent: record.agent,
    provider: record.provider ?? undefined,
    requests: record.snoozedPromptIds,
    faultAt: typeof record.snoozedFault === 'number' ? record.snoozedFault : undefined
  }
}

function suppress(
  { actions, snoozedPanes }: UnifiedThreads,
  pane: string,
  record: SavedThread,
  quiet: boolean,
  now: number,
  learned?: readonly WorkerRequests[]
): boolean {
  if (quiet && !snoozedPanes.has(pane)) {
    return false
  }
  return actions?.suppressNotification?.(pane, record, quiet, now, learned) ?? quiet
}

// Consecutive worker alerts can arrive before the first learned prompt is published.
const learnedWorkers = new WeakMap<SavedThread, readonly WorkerRequests[]>()

function workerFinish(
  state: UnifiedThreads,
  pane: string,
  identity: FinishIdentity,
  news: ThreadNotification,
  now: number
): boolean | undefined {
  if (
    !news.dispatch ||
    !news.requests?.length ||
    (news.state !== 'waiting' && news.state !== 'blocked')
  ) {
    return undefined
  }
  const parent = state.actions?.workerParent?.(pane, news.dispatch, identity.workspace)
  if (!parent || parent === pane) {
    return undefined
  }
  const lead = state.records.get(parent)
  if (!lead || (lead.snoozedUntil ?? 0) <= now || (identity.host && identity.host !== lead.host)) {
    return undefined
  }
  const workers = learnedWorkers.get(lead) ?? lead.snoozedWorkers
  const pending = workers?.find(
    (worker) => worker.pane === pane && worker.dispatch === news.dispatch
  )
  if (workers && pending && !pending.prompts && (!news.outcome || news.outcome === 'success')) {
    const learned = workers.map((worker) =>
      worker === pending ? { ...worker, prompts: news.requests } : worker
    )
    learnedWorkers.set(lead, learned)
    return suppress(state, parent, lead, true, now, learned)
  }
  const match = workerPromptMatch(workers, pane, news)
  return suppress(state, parent, lead, match === 'same', now)
}

/** A notification can be the only observation of a question that was answered immediately. */
export function isSnoozedFinish(
  paneKey: string | undefined,
  agentState: string | undefined,
  outcome: AgentTurnOutcome | undefined,
  identity: FinishIdentity
): boolean {
  if (paneKey === undefined) {
    return false
  }
  const state = useUnifiedThreads.getState()
  const now = Date.now()
  const news = { ...identity, state: agentState, outcome, provider: identity.provider ?? undefined }
  const worker = workerFinish(state, paneKey, identity, news, now)
  if (worker !== undefined) {
    return worker
  }
  const record = state.records.get(paneKey)
  if (
    !record ||
    (record.snoozedUntil ?? 0) <= now ||
    record.workspace !== identity.workspace ||
    (identity.host && identity.host !== record.host) ||
    (identity.agent && identity.agent !== record.agent) ||
    (identity.provider && record.provider && identity.provider !== record.provider)
  ) {
    return false
  }
  return suppress(
    state,
    paneKey,
    record,
    isQuietThreadFinish(notificationIdentity(record), news),
    now
  )
}
