import type { ThreadsReport, ThreadsSyncRequest } from '#shared/rpc-contract/threads/threads-params'
import {
  choiceStands,
  findThreadRecord,
  SAME_TURN_MS,
  threadKey,
  threadStamp,
  threadTurn,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type {
  SharedSnooze,
  SyncedThread,
  ThreadsSyncResult
} from '#shared/threads/thread-sync-wire'
import type { ThreadRow } from '../push/notifications/thread-notification-snoozes'
import { contentSnapshotId } from '../rpc/workspace-client-views/content-snapshot-id'
import { isOwnerFiled } from '../terminal/records/pty-audience'
import type { ThreadRecordStore } from './thread-record-store'
import { threadOfRow } from './thread-tabs'
import type { ThreadsDeps } from './threads-contract'

type Report = NonNullable<ThreadsReport[number]>
type ReportedChoice = NonNullable<Report['choice']>

/** How far two computers' notes of one snooze can lie apart. */
const SAME_SNOOZE_MS = 5000

/** A delete stands until the thread is used again, whatever another computer chose for its own old copy. */
function takesChoice(
  choice: ReportedChoice,
  { choice: prior, reopenedAt = 0 }: Pick<ThreadRecord, 'choice' | 'reopenedAt'>,
  turn: number | undefined
): boolean {
  // Who chose Done had to know of the turn. A delete covers one that its desktop had not heard of.
  const isPast =
    choice.state === 'deleted'
      ? choice.at <= reopenedAt || !choiceStands(choice, turn)
      : (turn ?? 0) > (choice.turn ? choice.turn + SAME_TURN_MS : choice.at)
  if (isPast) {
    return false
  }
  if (!choiceStands(prior, turn)) {
    return true
  }
  if (choice.state === 'deleted' && prior.state !== 'deleted') {
    return true
  }
  const reopens = prior.state !== 'deleted' || choice.state === 'deleted' || choice.reopened
  return !!reopens && choice.at > prior.at
}

/** What a tab is called before its agent names it. A desktop falls back to it when a server restarts. */
const UNNAMED = /^Terminal \d+$/

/** The name and time a desktop kept of a closed thread, where they are newer than this host's. */
function newerLook(old: ThreadRecord['last'], sent: Report['last']): ThreadRecord['last'] {
  if (!sent || sent.at <= (old?.at ?? 0)) {
    return undefined
  }
  return old && UNNAMED.test(sent.title) ? { ...sent, title: old.title } : sent
}

const newestTurn = (...turns: (number | undefined)[]): number | undefined =>
  Math.max(...turns.map((turn) => turn ?? 0)) || undefined

function merged(
  record: ThreadRecord | undefined,
  report: Report,
  row: ThreadRow | undefined,
  doneAfter: number
): ThreadRecord | undefined {
  const { choice, last, snooze: _snooze, ...thread } = report
  const { choice: prior, last: look } = record ?? {}
  const turn = newestTurn(threadTurn(row), look?.turn, last?.turn)
  const isOld = choice?.state === 'done' && choice.at < doneAfter
  const taken = choice && !isOld && takesChoice(choice, record ?? {}, turn) ? choice : undefined
  const held = taken ?? (choiceStands(prior, turn) ? prior : undefined)
  // Of two deletes, the later one can come from a desktop that missed a turn.
  const deletedTurn =
    taken?.state === 'deleted' && prior?.state === 'deleted' ? prior.turn : undefined
  // An open thread's name and time come from its own row.
  const newLook = row ? undefined : newerLook(look, last)
  const isDeleted = held?.state === 'deleted'
  if (!taken && (!newLook || isDeleted)) {
    return undefined
  }
  // The end of the agent it was deleted with must not pass for a return; the end of one opened since is.
  const isReturn =
    row && isDeleted && held && thread.pane !== row.paneKey && row.stateStartedAt > held.at
  return {
    ...record,
    ...thread,
    pane: isReturn ? thread.pane : (row?.paneKey ?? record?.pane ?? thread.pane),
    choice: taken
      ? { state: taken.state, at: taken.at, turn: newestTurn(turn, taken.turn, deletedTurn) }
      : prior,
    ...(taken?.reopened ? { reopenedAt: taken.at } : {}),
    last: isDeleted ? undefined : (newLook ?? look)
  }
}

const endedEarly = ({ returnedAt, until }: { returnedAt?: number; until: number }): boolean =>
  returnedAt !== undefined && returnedAt < until - SAME_SNOOZE_MS

/** A Done from before this is out of date: the person snoozed the thread since, or it came back early. */
function doneSince(store: ThreadRecordStore, thread: ThreadIdentity): number {
  const saved = store.savedSnooze(thread)?.row
  if (saved && 'cleared' in saved) {
    return endedEarly(saved) ? (saved.returnedAt ?? 0) : 0
  }
  return saved && saved.until > Date.now() ? (saved.setAt ?? saved.revision) : 0
}

const past = (at: number): number => Math.min(at, Date.now())

/** What comes from the future would never be overruled. */
function withoutFuture(report: Report): Report {
  const { choice, last } = report
  const clamped = <T extends { at: number; turn?: number }>(clock: T): T => ({
    ...clock,
    at: past(clock.at),
    ...(clock.turn === undefined ? {} : { turn: past(clock.turn) })
  })
  return {
    ...report,
    ...(choice ? { choice: clamped(choice) } : {}),
    ...(last ? { last: clamped(last) } : {})
  }
}

/** Takes in what a desktop kept of threads this host does not know, or chose since. */
export function acceptDesktopReport(
  threads: ThreadsReport,
  {
    store,
    keeps,
    rowOf,
    keepLook
  }: {
    store: ThreadRecordStore
    keeps: (workspace: string) => boolean
    rowOf: (thread: ThreadIdentity) => ThreadRow | undefined
    keepLook: (pane: string) => void
  }
): void {
  for (const sent of threads) {
    if (!sent) {
      continue
    }
    const report = withoutFuture(sent)
    const { snooze } = report
    const record = findThreadRecord(store.records(), report)
    const row = rowOf(report)
    // A choice made now for an old closed copy does not make the thread any newer. An open one's activity is its row's.
    const usedAt = (row ? report.choice?.at : report.last?.at) ?? threadStamp(report)
    if (
      !keeps(report.workspace) ||
      !(report.chat || report.provider) ||
      (!record && usedAt <= store.floor())
    ) {
      continue
    }
    const next = merged(record, report, row, doneSince(store, report))
    if (next) {
      store.put(next)
      if (next.choice !== record?.choice && next.choice?.state !== 'open') {
        endSnooze(store, next, row, {}, next.choice?.at)
      }
      if (row && !next.last) {
        keepLook(row.paneKey)
      }
    }
    if (snooze && 'endedAt' in snooze) {
      takeSnoozeEnd(store, report, row, { ...snooze, endedAt: past(snooze.endedAt) })
    } else if (snooze && !row && (next ?? record)?.choice?.state !== 'deleted') {
      // An open thread's snooze comes with its pane, as what mutes its alerts.
      const { until } = snooze
      const setAt = past(snooze.setAt)
      const saved = store.savedSnooze(report)?.row
      if (until > Date.now() && setAt > Math.max(saved?.setAt ?? 0, record?.choice?.at ?? 0)) {
        const { agent, provider } = report
        const sentAt = report.last?.at ?? record?.last?.at ?? 0
        store.saveSnooze(report, false, { agent, provider, until, sentAt }, setAt)
      }
    }
  }
}

function endSnooze(
  store: ThreadRecordStore,
  thread: ThreadIdentity,
  row: ThreadRow | undefined,
  back: { returnedAt?: number; seen?: true },
  endedAt?: number
): void {
  const saved = store.savedSnooze(thread)?.row
  if (saved) {
    const { agent, provider } = thread
    const end = { cleared: true as const, until: saved.until, agent, provider, ...back }
    // It may have been snoozed again since: an older snooze must not take the place of that one.
    const setAt = endedAt && Math.max(endedAt, saved.setAt ?? 0)
    store.saveSnooze(thread, !!row, end, setAt)
  }
}

/** Its pane may already have been told that the mute is over, which does not say that the thread came back. */
function takeSnoozeEnd(
  store: ThreadRecordStore,
  thread: ThreadIdentity,
  row: ThreadRow | undefined,
  { endedAt, seen }: { endedAt: number; seen?: true }
): void {
  const saved = store.savedSnooze(thread)?.row
  const setAt = saved?.setAt ?? 0
  const choice = findThreadRecord(store.records(), thread)?.choice
  // A Done has ended the snooze already. Someone who woke it after that says that it is open, too.
  if (choice?.state === 'done' && (choice.at >= endedAt || (saved && 'cleared' in saved))) {
    return
  }
  const isEnd =
    saved && 'cleared' in saved
      ? saved.returnedAt === undefined && Math.abs(setAt - endedAt) < SAME_SNOOZE_MS
      : !!saved && setAt < endedAt
  if (isEnd) {
    endSnooze(store, thread, row, { returnedAt: endedAt, seen }, endedAt)
  }
}

function sharedSnooze(
  store: ThreadRecordStore,
  record: ThreadRecord,
  now: number
): SharedSnooze | undefined {
  const row = store.savedSnooze(record)?.row
  if (!row) {
    return undefined
  }
  const setAt = row.setAt ?? row.revision
  if (!('cleared' in row)) {
    return row.until > now
      ? { until: row.until, setAt }
      : { endedAt: row.until, returnedAt: row.until, ...(row.seen ? { seen: true } : {}) }
  }
  if (row.undone) {
    return { endedAt: setAt, returnedAt: setAt, early: true, seen: true }
  }
  const { returnedAt, seen } = row
  return {
    endedAt: setAt,
    ...(returnedAt === undefined ? {} : { returnedAt }),
    ...(endedEarly(row) ? { early: true as const } : {}),
    ...(seen ? { seen } : {})
  }
}

/** Everything the person chose, for a desktop to bring its own copies in line with. */
function threadsForDesktops(store: ThreadRecordStore, now: number): SyncedThread[] {
  return Object.values(store.records()).map((record) => {
    const snooze = sharedSnooze(store, record, now)
    return { ...record, ...(snooze ? { snooze } : {}) }
  })
}

export function syncWithDesktop(
  { revision, report }: ThreadsSyncRequest,
  store: ThreadRecordStore,
  { agents, bots }: Pick<ThreadsDeps, 'agents' | 'bots'>,
  {
    keepLook,
    reported
  }: {
    keepLook: (pane: string) => void
    /** Runs once the report is taken in, before the answer is made. */
    reported: () => void
  }
): ThreadsSyncResult {
  if (report) {
    const rows = new Map(
      agents.paneAgentStatuses.list().flatMap((row): [string, ThreadRow][] => {
        const thread = threadOfRow(row)
        return thread ? [[threadKey(thread), row]] : []
      })
    )
    store.batch(() =>
      acceptDesktopReport(report, {
        store,
        keeps: (workspace) => isOwnerFiled(workspace) && !bots.botOfWorkspace(workspace),
        rowOf: (thread) => rows.get(threadKey(thread)),
        keepLook
      })
    )
  }
  reported()
  const now = Date.now()
  const threads = threadsForDesktops(store, now)
  const floor = store.floor()
  const next = contentSnapshotId(JSON.stringify([floor, threads]))
  return next === revision
    ? { revision: next, now, unchanged: true }
    : { revision: next, now, floor, threads }
}
