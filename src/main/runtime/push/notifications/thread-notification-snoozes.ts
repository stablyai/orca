import { agentMainAgentVerdict } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  hasNewThreadMessage,
  isQuietThreadFinish,
  terminalNotificationRequests,
  threadMessageIdentity,
  workerPromptMatch,
  type ThreadNotification,
  type ThreadNotificationIdentity,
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
    (row.returnedAt === undefined || Number.isFinite(row.returnedAt)) &&
    ('cleared' in row
      ? row.cleared === true
      : typeof row.agent === 'string' &&
        !!row.agent &&
        Number.isFinite(row.sentAt) &&
        (row.promptAt === undefined || Number.isFinite(row.promptAt)) &&
        validDigest(row.promptId) &&
        validDigest(row.promptInteractionId) &&
        (row.requests === undefined || Array.isArray(row.requests)) &&
        (row.standing === undefined || Array.isArray(row.standing)))
  )
}

const MAX_EXPIRED_ROWS = 200

/** What stays of a snooze whose time ran out. */
export function endedSnooze(
  row: ThreadNotificationSnooze
): Extract<ThreadNotificationSnooze, { cleared: true }> {
  const { until, revision, setAt, agent, provider, seen, undone } = row
  const returnedAt = 'cleared' in row ? row.returnedAt : until
  return { cleared: true, until, revision, setAt, agent, provider, returnedAt, seen, undone }
}

/** Expired rows keep their revision, so a late write cannot restart a mute; the newest are enough. */
function retainedRows(rows: ReturnType<typeof threadSnoozes>, now: number) {
  const kept = new Map<string, ThreadNotificationSnooze | number>()
  const expired: [string, ThreadNotificationSnooze | number][] = []
  for (const [pane, row] of Object.entries(rows ?? {})) {
    if (validRow(row)) {
      if (row.until > now) {
        kept.set(pane, row)
      } else {
        expired.push([pane, endedSnooze(row)])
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

const TIMER_SLACK_MS = 2000

const endsOnTime = (prior: ThreadNotificationSnooze | undefined, now: number): boolean =>
  !!prior && !('cleared' in prior) && prior.until - now < TIMER_SLACK_MS

export function setThreadNotificationSnooze(
  store: Store,
  { paneKey, revision, snooze, clearForMs = 0 }: SetThreadSnoozeRequest,
  { returnedAt, standing }: { returnedAt?: number; standing?: readonly string[] } = {}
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
    next.set(paneKey, {
      ...identity,
      revision,
      until,
      setAt: same ? same.setAt : now,
      // Naming no question, the sender saw none.
      standing: same ? same.standing : identity.requests?.length ? standing : undefined
    })
  } else {
    // Wake can arrive first if the initial write timed out on a different connection.
    next.set(paneKey, {
      cleared: true,
      until: Math.max(prior?.until ?? 0, now + clearForMs),
      revision,
      setAt: now,
      agent: prior?.agent,
      provider: prior?.provider,
      // A desktop's own timer can fire just before this host's, or just after.
      ...(prior && 'cleared' in prior ? { returnedAt: prior.returnedAt, seen: prior.seen } : {}),
      ...(returnedAt !== undefined || endsOnTime(prior, now)
        ? { returnedAt: returnedAt ?? prior?.until }
        : {})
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
        setThreadNotificationSnooze(
          store,
          { paneKey: key, revision, snooze: null },
          { returnedAt: now }
        )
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
  const otherSession = !!news.provider && !!snooze.provider && news.provider !== snooze.provider
  const returnedAt = otherSession || hasNewThreadMessage(snooze, news) ? undefined : now
  setThreadNotificationSnooze(store, { paneKey, revision, snooze: null }, { returnedAt })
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

type Thread = { agent: string; provider?: string }
type ActiveSnooze = Exclude<ThreadNotificationSnooze, { cleared: true }>
/** A chat's row, with the prompts its summary names. */
export type ThreadRow = AgentStatusIpcPayload & { pendingPromptIds?: readonly string[] }
export type ThreadSnoozeState = { until: number } | { returnedAt: number; seen?: true } | undefined

/** After this long a thread that woke no longer calls for attention. */
const WOKE_FOR_MS = 7 * 24 * 60 * 60 * 1000

/** One pane can run several sessions in turn; its snooze is one's alone. */
export function isSnoozeOf(
  saved: ThreadNotificationSnooze | number | undefined,
  { agent, provider }: Thread
): saved is ThreadNotificationSnooze {
  return (
    validRow(saved) &&
    (!saved.agent || saved.agent === agent) &&
    (!saved.provider || !provider || saved.provider === provider)
  )
}

/** A hook can answer a question, and work resume after a failure, before an alert would go out for it. */
export const SNOOZE_NEWS_STANDS_MS = 3000

/** What a thread's saved snooze comes to now. `row`: its agent's current status, if it still has one. */
export function threadSnoozeState(
  saved: ThreadNotificationSnooze | number | undefined,
  thread: Thread,
  row: ThreadRow | undefined,
  now: number
): ThreadSnoozeState {
  if (!isSnoozeOf(saved, thread)) {
    return undefined
  }
  const back = (returnedAt: number, seen?: true): ThreadSnoozeState => ({
    returnedAt,
    // A person who wrote to it since has seen it.
    ...(seen || (row?.personSentAt ?? 0) > returnedAt || now - returnedAt > WOKE_FOR_MS
      ? { seen: true }
      : {})
  })
  if ('cleared' in saved) {
    return saved.returnedAt === undefined ? undefined : back(saved.returnedAt, saved.seen)
  }
  if (row) {
    const said = agentRowNews(row)
    // A stop is the person's own, or a restart's: only its alert ends a snooze.
    const news = said.outcome === 'failure' ? said : { ...said, outcome: undefined }
    const baseline = sinceSnoozed(saved, row, news)
    if (!isQuietThreadFinish(baseline, news)) {
      if (hasNewThreadMessage(baseline, news)) {
        return undefined
      }
      if (now - row.stateStartedAt >= SNOOZE_NEWS_STANDS_MS) {
        return back(Math.min(row.receivedAt, saved.until))
      }
    }
  }
  return saved.until > now ? { until: saved.until } : back(saved.until)
}

/** What stood when the host took the snooze is not news, even where its sender could not name it. */
function sinceSnoozed(saved: ActiveSnooze, row: ThreadRow, news: ThreadNotification) {
  const setAt = saved.setAt ?? Infinity
  const byClock =
    saved.requests?.length && row.stateStartedAt <= setAt
      ? (news.requests ?? []).filter((id) => id.startsWith('state:'))
      : []
  return {
    ...saved,
    sentAt: Math.max(saved.sentAt, setAt),
    requests: [...(saved.requests ?? []), ...(saved.standing ?? []), ...byClock],
    faultAt: saved.faultAt ?? ((news.faultAt ?? Infinity) <= setAt ? news.faultAt : undefined)
  }
}

/** The questions that wait in a row, for a snooze that starts now. */
export function standingRequests(row: ThreadRow): readonly string[] | undefined {
  return terminalNotificationRequests(row.state, row)
}

/** Names each question or fault of a row that the snooze was not set over. */
function freshNews(saved: ActiveSnooze, row: ThreadRow): string[] {
  const { requests = [], outcome, faultAt } = agentRowNews(row)
  const known = sinceSnoozed(saved, row, { requests, faultAt })
  return [
    ...requests.filter((id) => !known.requests.includes(id)),
    ...(outcome === 'failure' && faultAt !== known.faultAt ? [`fault:${faultAt}`] : [])
  ]
}

/**
 * Ends the pane's snooze for good on the person's own message, or on news of its agent that has stood long enough,
 * which a later status may no longer show. `seenAt`: when the oldest of some news was first seen. Answers the news
 * that has yet to stand.
 */
export function endThreadSnoozeOnNews(
  store: Store,
  row: ThreadRow,
  seenAt: (news: readonly string[]) => number
): readonly string[] {
  const { paneKey, agentType: agent, providerSession } = row
  const saved = threadSnoozes(store)?.[paneKey]
  const now = Date.now()
  if (!validRow(saved) || 'cleared' in saved || saved.until <= now || !agent) {
    return []
  }
  const thread = { agent, provider: providerSession?.id }
  // An agent that has not said its session yet may be another one in this pane.
  if (!isSnoozeOf(saved, thread) || (saved.provider && !thread.provider)) {
    return []
  }
  const state = threadSnoozeState(saved, thread, row, now + SNOOZE_NEWS_STANDS_MS)
  if (state && ('until' in state || state.returnedAt >= saved.until)) {
    return []
  }
  const news = freshNews(saved, row)
  if (state && now - seenAt(news) < SNOOZE_NEWS_STANDS_MS) {
    return news
  }
  const { revision } = saved
  setThreadNotificationSnooze(
    store,
    { paneKey, revision, snooze: null },
    { returnedAt: state?.returnedAt }
  )
  return []
}

export type NewSnooze =
  | (ThreadNotificationIdentity & { until: number })
  | Omit<Extract<ThreadNotificationSnooze, { cleared: true }>, 'revision' | 'setAt'>

/** Writes a snooze, or its end, over whatever was saved there. Answers its revision. */
export function writeThreadSnooze(
  store: Store,
  key: string,
  snooze: NewSnooze,
  above = 0,
  setAt?: number
): number {
  const now = Date.now()
  const rows = retainedRows(threadSnoozes(store), now)
  const last = rows.get(key)
  const revision = Math.max(now, above + 1, last === undefined ? 0 : revisionOf(last) + 1)
  rows.set(key, { ...snooze, revision, setAt: setAt ?? now })
  store.updateUI?.({ threadNotificationSnoozes: Object.fromEntries(rows) })
  return revision
}

/** What already stands in the row must not end a snooze that starts now. */
export function snoozeBaseline(row: ThreadRow): Omit<ThreadNotificationIdentity, 'agent'> {
  const news = agentRowNews(row)
  const { provider, promptId, promptAt, promptInteractionId, faultAt, requests } = news
  const sentAt = news.sentAt ?? promptAt ?? row.stateStartedAt
  return { sentAt, provider, promptId, promptAt, promptInteractionId, faultAt, requests }
}

/** Opening or reading a thread that woke ends its Woke mark. */
export function markThreadsSeen(
  store: Store,
  paneKeys: Iterable<string>,
  readAt?: Readonly<Record<string, number>>
): void {
  const saved = threadSnoozes(store)
  const now = Date.now()
  const woke = [...paneKeys].filter((pane) => {
    const row = saved?.[pane]
    return (
      validRow(row) &&
      !row.seen &&
      (endedSnooze(row).returnedAt ?? Infinity) <= (readAt ? (readAt[pane] ?? 0) : now)
    )
  })
  if (woke.length) {
    const rows = retainedRows(saved, now)
    for (const pane of woke) {
      const row = rows.get(pane)
      if (typeof row === 'object') {
        rows.set(pane, { ...row, seen: true })
      }
    }
    store.updateUI?.({ threadNotificationSnoozes: Object.fromEntries(rows) })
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
