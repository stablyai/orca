import { agentMainAgentVerdict } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  hasNewThreadMessage,
  isQuietThreadFinish,
  terminalNotificationRequests,
  threadMessageIdentity,
  workerPromptMatch,
  type ThreadNotification,
  type ThreadNotificationSnooze
} from '#shared/notifications/thread-snooze'
import type {
  SetThreadSnoozeRequest,
  SetThreadSnoozeResult
} from '#shared/rpc-contract/notifications/notifications-params'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type Store = Pick<RuntimeStore, 'getActivityMarkRecords' | 'getUI' | 'updateUI'>

export function threadSnoozes(store: Store) {
  const rows = (store.getActivityMarkRecords?.() ?? store.getUI?.())?.threadNotificationSnoozes
  return rows && typeof rows === 'object' && !Array.isArray(rows) ? rows : undefined
}

function validDigest(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
}

/** A damaged preference must never drop an alert or terminate the notification subscription. */
function validRow(
  row: ThreadNotificationSnooze | number | undefined
): row is ThreadNotificationSnooze {
  return (
    !!row &&
    typeof row === 'object' &&
    Number.isFinite(row.until) &&
    Number.isSafeInteger(row.revision) &&
    row.revision > 0 &&
    ('cleared' in row
      ? row.cleared === true
      : typeof row.agent === 'string' &&
        !!row.agent &&
        Number.isFinite(row.sentAt) &&
        (row.promptAt === undefined || Number.isFinite(row.promptAt)) &&
        validDigest(row.promptId) &&
        validDigest(row.promptInteractionId) &&
        (row.requests === undefined || Array.isArray(row.requests)))
  )
}

const MAX_EXPIRED_ROWS = 200

/** Expired rows keep their revision, so a late write cannot restart a mute; the newest are enough. */
function retainedRows(rows: ReturnType<typeof threadSnoozes>, now: number) {
  const kept = new Map<string, ThreadNotificationSnooze | number>()
  const expired: [string, ThreadNotificationSnooze | number][] = []
  for (const [pane, row] of Object.entries(rows ?? {})) {
    if (validRow(row)) {
      if (row.until > now) {
        kept.set(pane, row)
      } else {
        const { until, revision, setAt } = row
        const wokeAt = 'cleared' in row ? row.wokeAt : until
        expired.push([pane, { cleared: true, until, revision, setAt, wokeAt }])
      }
    } else if (typeof row === 'number' && Number.isSafeInteger(row) && row > 0) {
      expired.push([pane, row])
    }
  }
  if (expired.length > MAX_EXPIRED_ROWS) {
    expired.sort(([, a], [, b]) => revisionOf(b) - revisionOf(a)).length = MAX_EXPIRED_ROWS
  }
  for (const [pane, row] of expired) {
    kept.set(pane, row)
  }
  return kept
}

const revisionOf = (row: ThreadNotificationSnooze | number): number =>
  typeof row === 'number' ? row : row.revision

function refusal(
  last: ThreadNotificationSnooze | number | undefined,
  now: number
): SetThreadSnoozeResult {
  return typeof last === 'object' && typeof last.setAt === 'number'
    ? { applied: false, revision: last.revision, ageMs: Math.max(0, now - last.setAt) }
    : { applied: false }
}

export function setThreadNotificationSnooze(
  store: Store,
  { paneKey, revision, snooze, clearForMs = 0 }: SetThreadSnoozeRequest,
  wokeAt?: number
): SetThreadSnoozeResult {
  if (!store.updateUI) {
    return { applied: false }
  }
  const now = Date.now()
  const next = retainedRows(threadSnoozes(store), now)
  const last = next.get(paneKey)
  if (typeof last === 'number' && revision <= last) {
    return refusal(last, now)
  }
  const prior = typeof last === 'number' ? undefined : last
  if (prior && (prior.revision > revision || (prior.revision === revision && 'cleared' in prior))) {
    return refusal(prior, now)
  }
  if (snooze) {
    const { remainingMs, ...identity } = snooze
    // The same revision can learn prompt IDs, but cannot extend the mute.
    const same = prior?.revision === revision ? prior : undefined
    const until = same?.until ?? now + remainingMs
    next.set(paneKey, { ...identity, revision, until, setAt: same ? same.setAt : now })
  } else {
    // Wake can arrive first if the initial write timed out on a different connection.
    next.set(paneKey, {
      cleared: true,
      until: Math.max(prior?.until ?? 0, now + clearForMs),
      revision,
      setAt: now,
      wokeAt
    })
  }
  store.updateUI({ threadNotificationSnoozes: Object.fromEntries(next) })
  return { applied: true }
}

/** The execution host can keep sending phone alerts after the desktop disconnects. */
export function isPhoneFinishSnoozed(
  store: Store,
  paneKey: string,
  news: ThreadNotification
): boolean {
  const rows = threadSnoozes(store)
  const now = Date.now()
  if (rows && news.dispatch && news.requests?.length) {
    for (const [key, lead] of Object.entries(rows)) {
      if (!validRow(lead) || lead.until <= now || 'cleared' in lead) {
        continue
      }
      const match = workerPromptMatch(lead.workerPrompts, paneKey, news)
      if (match === 'same') {
        return true
      }
      if (match === 'new') {
        const { revision } = lead
        setThreadNotificationSnooze(store, { paneKey: key, revision, snooze: null }, now)
      }
    }
  }
  const snooze = rows?.[paneKey]
  if (!validRow(snooze) || snooze.until <= now || 'cleared' in snooze) {
    return false
  }
  if (isQuietThreadFinish(snooze, news)) {
    return true
  }
  const { revision } = snooze
  const wokeAt = hasNewThreadMessage(snooze, news) ? undefined : now
  setThreadNotificationSnooze(store, { paneKey, revision, snooze: null }, wokeAt)
  return false
}

function agentRowNews(row: AgentStatusIpcPayload, dispatch?: string): ThreadNotification {
  return {
    state: row.state,
    outcome: agentMainAgentVerdict(row) ?? undefined,
    agent: row.agentType,
    provider: row.providerSession?.id,
    dispatch,
    ...threadMessageIdentity(row, row.receivedAt, true),
    faultAt: row.turnEndedAt ?? row.mainAgent?.stateStartedAt ?? row.stateStartedAt,
    requests: terminalNotificationRequests(row.state, row)
  }
}

/** Writes a pane's snooze over whatever it had, in this host's own order. */
export function writeThreadSnooze(
  store: Store,
  pane: string,
  snooze: (Partial<ThreadNotificationSnooze> & { until: number }) | undefined
): number {
  const now = Date.now()
  const rows = retainedRows(threadSnoozes(store), now)
  const last = rows.get(pane)
  const revision = Math.max(now, last === undefined ? 0 : revisionOf(last) + 1)
  const cleared = { cleared: true as const, until: typeof last === 'object' ? last.until : 0 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers pass a saved row or a full identity; validRow checks each read.
  const next = { ...(snooze ?? cleared), revision, setAt: now } as ThreadNotificationSnooze
  rows.set(pane, next)
  store.updateUI?.({ threadNotificationSnoozes: Object.fromEntries(rows) })
  return revision
}

/** What already stands in the row must not end a snooze that starts now. */
export function snoozeBaseline(row: AgentStatusIpcPayload): Omit<ThreadNotification, 'dispatch'> {
  const { state: _state, outcome: _outcome, sentAt, ...news } = agentRowNews(row)
  return { ...news, sentAt: sentAt ?? news.promptAt ?? row.stateStartedAt }
}

/** What a thread's saved snooze comes to now. `row`: its agent's current status, if it still has one. */
export function threadSnoozeState(
  saved: ThreadNotificationSnooze | number | undefined,
  row: AgentStatusIpcPayload | undefined,
  now: number
): { until: number } | { wokeAt: number } | undefined {
  if (!validRow(saved)) {
    return undefined
  }
  if ('cleared' in saved) {
    return saved.wokeAt === undefined ? undefined : wokenAt(saved.wokeAt, row)
  }
  if (row) {
    const news = agentRowNews(row)
    const baseline = sinceSnoozed(saved, row, news)
    if (!isQuietThreadFinish(baseline, news)) {
      const ownDoing =
        hasNewThreadMessage(baseline, news) ||
        (!!news.agent && news.agent !== saved.agent) ||
        (!!news.provider && !!saved.provider && news.provider !== saved.provider)
      return ownDoing ? undefined : wokenAt(Math.min(now, saved.until), row)
    }
  }
  return saved.until > now ? { until: saved.until } : wokenAt(saved.until, row)
}

/** A person who wrote to it since has seen it. */
function wokenAt(wokeAt: number, row: AgentStatusIpcPayload | undefined) {
  return (row?.personSentAt ?? 0) > wokeAt ? undefined : { wokeAt }
}

/** What stood when the host took the snooze is not news, even where its sender could not name it. */
function sinceSnoozed(
  saved: Exclude<ThreadNotificationSnooze, { cleared: true }>,
  row: AgentStatusIpcPayload,
  news: ThreadNotification
) {
  const setAt = saved.setAt ?? Infinity
  return {
    ...saved,
    sentAt: Math.max(saved.sentAt, setAt),
    requests: saved.requests ?? (row.stateStartedAt <= setAt ? news.requests : undefined),
    faultAt: saved.faultAt ?? ((news.faultAt ?? Infinity) <= setAt ? news.faultAt : undefined)
  }
}

/** Ends the pane's snooze for good once its agent has news, which a later status may no longer show. */
export function endThreadSnoozeOnNews(store: Store, row: AgentStatusIpcPayload): void {
  const saved = threadSnoozes(store)?.[row.paneKey]
  const now = Date.now()
  if (!validRow(saved) || 'cleared' in saved || saved.until <= now) {
    return
  }
  const state = threadSnoozeState(saved, row, now)
  if (!state || 'wokeAt' in state) {
    endThreadSnooze(store, row.paneKey, state?.wokeAt)
  }
}

/** `wokeAt`: when it ended by itself, for the thread to show that it woke. */
export function endThreadSnooze(store: Store, paneKey: string, wokeAt?: number): void {
  const saved = threadSnoozes(store)?.[paneKey]
  if (saved !== undefined) {
    const revision = revisionOf(saved)
    setThreadNotificationSnooze(store, { paneKey, revision, snooze: null }, wokeAt)
  }
}

/** Whether the news in an agent's current row can wait until its thread wakes. */
export function isAgentRowSnoozed(
  store: Store & Pick<RuntimeStore, 'getSettings'>,
  row: AgentStatusIpcPayload,
  dispatch: string | undefined
): boolean {
  const rows = threadSnoozes(store)
  if (
    !rows ||
    // A working agent's bell may be its only way to ask.
    row.state === 'working' ||
    // Turned off, the sidebar shows no snoozes. A host without a window never set it.
    store.getSettings().experimentalUnifiedSidebar === false
  ) {
    return false
  }
  const news = agentRowNews(row, dispatch)
  const now = Date.now()
  return Object.entries(rows).some(
    ([pane, snooze]) =>
      validRow(snooze) &&
      snooze.until > now &&
      !('cleared' in snooze) &&
      ((pane === row.paneKey && isQuietThreadFinish(snooze, news)) ||
        workerPromptMatch(snooze.workerPrompts, row.paneKey, news) === 'same')
  )
}
