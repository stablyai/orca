import type { AgentTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { agentMainAgentVerdict } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import {
  isQuietThreadFinish,
  terminalNotificationRequests,
  threadMessageIdentity,
  workerPromptMatch,
  type ThreadNotification
} from '#shared/notifications/thread-snooze'
import { isRetainedProgramResult } from '#shared/program-status/program-status-row'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { SavedThread, WorkerRequests } from '../thread-record'
import { useUnifiedThreads, type UnifiedThreads } from '../unified/unified-threads-store'
import { notificationIdentity } from './notification-identity'
import { endSharedSnooze, readSharedSnoozes } from './shared-snoozes'

type FinishIdentity = Pick<SavedThread, 'workspace'> & {
  requests?: readonly string[]
  faultAt?: number
  dispatch?: string
  promptAt?: number
} & Partial<
    Pick<SavedThread, 'host' | 'agent' | 'provider' | 'sentAt' | 'promptId' | 'promptInteractionId'>
  >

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
  if (record.snoozeFromHost) {
    // This window may only now hear of what already stood there. Its host says whether that ends the snooze.
    return quiet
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

function matchesFinish(
  row: Pick<SavedThread, 'workspace' | 'host' | 'agent'> & { provider?: string | null },
  identity: FinishIdentity
): boolean {
  return (
    row.workspace === identity.workspace &&
    (!identity.host || identity.host === row.host) &&
    (!identity.agent || identity.agent === row.agent) &&
    (!identity.provider || !row.provider || identity.provider === row.provider)
  )
}

/** Mirrors the main window's rules on the snoozes it shares. */
function isSnoozedElsewhere(
  pane: string,
  identity: FinishIdentity,
  news: ThreadNotification,
  now: number
): boolean {
  const { activeOrcaProfileId: profile, settings } = useAppStore.getState()
  if (!profile || settings?.experimentalUnifiedSidebar !== true) {
    return false
  }
  for (const row of readSharedSnoozes(profile, now)) {
    const worker =
      !identity.host || identity.host === row.host
        ? workerPromptMatch(row.workerPrompts, pane, news)
        : undefined
    if (!worker && (row.pane !== pane || !matchesFinish(row, identity))) {
      continue
    }
    if (worker ? worker === 'same' : isQuietThreadFinish(row, news)) {
      return true
    }
    if (!row.snoozeFromHost) {
      endSharedSnooze(profile, row, now)
    }
  }
  return false
}

/** Agents can ring the bell as they finish. A working agent's bell may be its only way to ask. */
export function isSnoozedFinishBell(workspace: string, paneKey: string | undefined): boolean {
  const app = useAppStore.getState()
  const entry = paneKey === undefined ? undefined : app.agentStatusByPaneKey.get(paneKey)
  if (paneKey === undefined || !entry || entry.state === 'working') {
    return false
  }
  // Its program may have exited, so another one can be ringing.
  if (isRetainedProgramResult(entry)) {
    return false
  }
  const now = Date.now()
  const snoozes = bellSnoozes(app, paneKey, now).filter((row) =>
    matchesFinish(row, {
      workspace,
      agent: entry.agentType,
      provider: entry.providerSession?.id
    })
  )
  if (!snoozes.length) {
    return false
  }
  const news = {
    ...threadMessageIdentity(entry, entry.updatedAt, true),
    agent: entry.agentType,
    provider: entry.providerSession?.id,
    state: entry.state,
    outcome: agentMainAgentVerdict(entry) ?? undefined,
    faultAt: entry.turnEndedAt ?? entry.mainAgent?.stateStartedAt ?? entry.stateStartedAt,
    requests: terminalNotificationRequests(entry.state, entry)
  }
  return snoozes.some((row) => isQuietThreadFinish(row, news))
}

function bellSnoozes(app: AppState, pane: string, now: number) {
  if (isSecondaryAppWindow()) {
    const { activeOrcaProfileId: profile, settings } = app
    return profile && settings?.experimentalUnifiedSidebar === true
      ? readSharedSnoozes(profile, now).filter((row) => row.pane === pane)
      : []
  }
  const { records, snoozedPanes } = useUnifiedThreads.getState()
  const record = snoozedPanes.has(pane) ? records.get(pane) : undefined
  return record && (record.snoozedUntil ?? 0) > now
    ? [{ ...notificationIdentity(record), host: record.host, workspace: record.workspace }]
    : []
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
  const now = Date.now()
  const news = { ...identity, state: agentState, outcome, provider: identity.provider ?? undefined }
  if (isSecondaryAppWindow()) {
    return isSnoozedElsewhere(paneKey, identity, news, now)
  }
  const state = useUnifiedThreads.getState()
  const worker = workerFinish(state, paneKey, identity, news, now)
  if (worker !== undefined) {
    return worker
  }
  const record = state.records.get(paneKey)
  if (!record || (record.snoozedUntil ?? 0) <= now || !matchesFinish(record, identity)) {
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
