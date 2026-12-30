import { agentMainAgentVerdict } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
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

function read(store: Store) {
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
function retainedRows(rows: ReturnType<typeof read>, now: number) {
  const kept = new Map<string, ThreadNotificationSnooze | number>()
  const expired: [string, ThreadNotificationSnooze | number][] = []
  for (const [pane, row] of Object.entries(rows ?? {})) {
    if (validRow(row)) {
      if (row.until > now) {
        kept.set(pane, row)
      } else {
        const { until, revision, setAt } = row
        expired.push([pane, { cleared: true, until, revision, setAt }])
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
  { paneKey, revision, snooze, clearForMs = 0 }: SetThreadSnoozeRequest
): SetThreadSnoozeResult {
  if (!store.updateUI) {
    return { applied: false }
  }
  const now = Date.now()
  const next = retainedRows(read(store), now)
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
      setAt: now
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
  const rows = read(store)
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
        setThreadNotificationSnooze(store, { paneKey: key, revision: lead.revision, snooze: null })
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
  setThreadNotificationSnooze(store, { paneKey, revision: snooze.revision, snooze: null })
  return false
}

/** Whether the news in an agent's current row can wait until its thread wakes. */
export function isAgentRowSnoozed(
  store: Store & Pick<RuntimeStore, 'getSettings'>,
  row: AgentStatusIpcPayload,
  dispatch: string | undefined
): boolean {
  const rows = read(store)
  if (
    !rows ||
    // A working agent's bell may be its only way to ask.
    row.state === 'working' ||
    // Turned off, the sidebar shows no snoozes. A host without a window never set it.
    store.getSettings().experimentalUnifiedSidebar === false
  ) {
    return false
  }
  const news: ThreadNotification = {
    state: row.state,
    outcome: agentMainAgentVerdict(row) ?? undefined,
    agent: row.agentType,
    provider: row.providerSession?.id,
    dispatch,
    ...threadMessageIdentity(row, row.receivedAt, true),
    faultAt: row.turnEndedAt ?? row.mainAgent?.stateStartedAt ?? row.stateStartedAt,
    requests: terminalNotificationRequests(row.state, row)
  }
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
