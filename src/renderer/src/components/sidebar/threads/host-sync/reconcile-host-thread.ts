import type { ThreadsReport } from '#shared/rpc-contract/threads/threads-params'
import {
  choiceStands,
  SAME_TURN_MS,
  threadKey,
  type ThreadChoice,
  type ThreadIdentity
} from '#shared/threads/thread-record'
import type { SyncedThread } from '#shared/threads/thread-sync-wire'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import { choiceRevision, snoozeOf } from '../snooze/snooze-history'
import { WEEK, type SavedThread } from '../thread-record'

export type HostThreads = {
  /** What to add to a time on the host's clock. Turns and `last` stay on the host's: rows carry them so too. */
  behind: number
  /** When this was asked for: it can miss what the window sent later. */
  askedAt: number
  /** The host takes no thread it does not know that was last used before this. */
  floor: number
  threads: ReadonlyMap<string, SyncedThread>
}
export type ThreadReport = NonNullable<ThreadsReport[number]>

const MAX_TITLE_CHARS = 200
/** Two computers never agree on a snooze to the millisecond: each counts what was left when it heard. */
const SAME_SNOOZE_MS = 5000

type HostIdentity = { key: string; thread: ThreadIdentity }
const identities = new WeakMap<SavedThread, HostIdentity | null>()

/** The thread as its host names it. Undefined for one that no session identifies yet. */
export function hostIdentity(row: SavedThread): HostIdentity | undefined {
  let identity = identities.get(row)
  if (identity === undefined) {
    const { workspace, agent, chat, provider, tabOnly } = row
    const pane = row.boundPane ?? row.pane
    const session = chat ? { chat } : provider ? { provider } : undefined
    const thread = session && {
      workspace,
      agent,
      pane: chat ? pane : toHostSessionPaneKey(pane),
      ...session
    }
    identity = !tabOnly && thread ? { key: threadKey(thread), thread } : null
    identities.set(row, identity)
  }
  return identity ?? undefined
}

/** Whether a closed row is done only because nobody touched it for a week, as every computer decides alike. */
function settledItself(row: SavedThread): boolean {
  const usedAt = Math.max(row.at, row.reopenedAt ?? 0, row.resumedAt ?? 0)
  return row.completionAt === usedAt + WEEK
}

/** A time of the row's turn on its host's clock. */
const onHost = (at: number, row: SavedThread, behind: number): number =>
  row.turnSeenHere ? at - behind : at

/** What the host chose, unless a newer turn began here. */
const hostChoice = (host: SyncedThread | undefined, row: SavedThread, behind: number) =>
  choiceStands(host?.choice, row.turn ? onHost(row.turn, row, behind) : undefined)
    ? host?.choice
    : undefined

const isNewTurn = (turn: number, row: SavedThread, behind: number): boolean =>
  turn > onHost(row.turn || row.at, row, behind) + SAME_TURN_MS

function ownChoice(row: SavedThread, behind: number): ThreadChoice | undefined {
  // The host has its own time of a turn that this window dated.
  const turn = row.turnSeenHere ? undefined : row.turn || undefined
  // Older versions kept no time of some choices.
  const usedAt = onHost(row.at, row, behind) + behind
  if (row.deleted) {
    return { state: 'deleted', at: Math.max(row.completionAt ?? 0, usedAt), turn }
  }
  const at = row.completionAt ?? usedAt
  if (row.done || row.archived) {
    return settledItself(row) ? undefined : { state: 'done', at, turn }
  }
  return row.completionAt === undefined ? undefined : { state: 'open', at, turn }
}

const sameSnooze = (a: number | undefined, b: number): boolean =>
  a !== undefined && Math.abs(a - b) < SAME_SNOOZE_MS

export const hasSameSnooze = (
  row: SavedThread,
  { until }: { until: number },
  behind: number
): boolean => sameSnooze(row.snoozedUntil, until + behind)

type Context = {
  isOpen: boolean
  now: number
  /** The host's last snooze of it that this window had too, by when it was set there. */
  heldSnooze?: number
  /** When it was opened again here after it had been deleted. */
  reopenedAt?: number
}

/** A thread deleted here and since used or reopened elsewhere is no longer deleted. */
function backSinceDelete(
  row: SavedThread,
  { last, choice, reopenedAt }: SyncedThread,
  behind: number
): SavedThread | undefined {
  // The delete covers a turn that this window had not heard of yet.
  const turn = last?.turn ?? 0
  const isUsed = isNewTurn(turn, row, behind) && turn + behind > choiceRevision(row)
  const isReopened = reopenedAt !== undefined && reopenedAt + behind > choiceRevision(row)
  return last && choice?.state !== 'deleted' && (isUsed || isReopened)
    ? {
        ...row,
        ...snoozeOf(),
        deleted: undefined,
        archived: undefined,
        done: false,
        completionAt: undefined,
        title: last.title,
        at: last.at,
        turn: last.turn ?? row.turn,
        turnSeenHere: undefined
      }
    : undefined
}

/** A closed thread as its host last saw it, where it went on while this window was away. */
function withHostLook(
  row: SavedThread,
  { last, snooze }: SyncedThread,
  behind: number
): SavedThread {
  if (!last?.turn || !isNewTurn(last.turn, row, behind)) {
    return row
  }
  const { title, at, turn } = last
  const isOver = turn + behind > (row.completionAt ?? 0)
  return {
    ...row,
    title,
    at,
    turn,
    turnSeenHere: undefined,
    ...(isOver
      ? { done: false, archived: undefined, completionAt: undefined, reopenedAt: undefined }
      : {}),
    ...(isOver && !(snooze && 'until' in snooze) ? snoozeOf() : {})
  }
}

/** `chosenAt`: when the person last chose here, which only a newer snooze undoes. */
function takeSnooze(
  row: SavedThread,
  snooze: { until: number; setAt: number },
  behind: number,
  { now, heldSnooze, chosenAt }: { now: number; heldSnooze?: number; chosenAt: number }
): SavedThread {
  const until = snooze.until + behind
  const setAt = snooze.setAt + behind
  // It was over here already, which its host is about to say.
  const isPast = row.snoozedUntil === undefined && snooze.setAt === heldSnooze
  // Snoozing a Done thread also reopens it, at the same moment.
  if (until <= now || sameSnooze(row.snoozedUntil, until) || isPast || setAt < chosenAt) {
    return row
  }
  const changedAt = Math.max(setAt, row.completionAt ?? 0)
  return {
    ...row,
    archived: undefined,
    done: false,
    completionAt: changedAt,
    ...snoozeOf({ snoozedUntil: until, snoozeChangedAt: changedAt, snoozeFromHost: true })
  }
}

/** A snooze that ended with a `returnedAt`. Without one only its pane's mute is over: another session runs there, or this window woke it. */
function takeReturn(
  row: SavedThread,
  snooze: { returnedAt: number; early?: true; seen?: true },
  behind: number,
  now: number,
  doneAt: number | undefined
): SavedThread {
  const endedAt = snooze.returnedAt + behind
  const returnedAt = Math.min(endedAt, now)
  // A snooze that ran out there says nothing of a longer one made here since.
  const isOver =
    row.snoozedUntil !== undefined &&
    (snooze.early ? returnedAt > (row.snoozeChangedAt ?? 0) : sameSnooze(row.snoozedUntil, endedAt))
  const next =
    doneAt !== undefined && returnedAt > doneAt
      ? {
          ...row,
          archived: undefined,
          done: false,
          completionAt: returnedAt,
          reopenedAt: returnedAt
        }
      : row
  if (isOver) {
    const wokeAt = snooze.seen ? undefined : returnedAt
    const reopenedAt = Math.max(next.reopenedAt ?? 0, returnedAt)
    return { ...next, ...snoozeOf({ wokeAt, snoozeChangedAt: returnedAt }), reopenedAt }
  }
  const seenUntil = snooze.seen ? returnedAt + SAME_SNOOZE_MS : 0
  return next.wokeAt !== undefined && next.wokeAt < seenUntil
    ? { ...next, wokeAt: undefined }
    : next
}

/** The row with what was chosen for it elsewhere since, or undefined when nothing was. */
export function takeHostThread(
  saved: SavedThread,
  host: SyncedThread | undefined,
  behind: number,
  { isOpen, now, heldSnooze, reopenedAt }: Context
): SavedThread | undefined {
  // An unconfirmed stop owns the row; this runs again once it has settled.
  if (!host || saved.pendingClose) {
    return undefined
  }
  if (saved.deleted) {
    return backSinceDelete(saved, host, behind)
  }
  const row = isOpen ? saved : withHostLook(saved, host, behind)
  // A snooze that ended by itself since is nobody's choice.
  const chosenAt = row.completionAt ?? 0
  const { snooze } = host
  const choice = hostChoice(host, row, behind)
  const at = (choice?.at ?? 0) + behind
  if (choice?.state === 'deleted') {
    return isOpen || (reopenedAt !== undefined && reopenedAt > at)
      ? undefined
      : { ...row, ...snoozeOf(), title: '', deleted: true, done: undefined, completionAt: at }
  }
  let next = row
  const isDone = !!(row.done || row.archived)
  if (choice && isDone !== (choice.state === 'done') && at > chosenAt) {
    next = {
      ...row,
      ...(isDone ? {} : snoozeOf()),
      archived: undefined,
      done: !isDone,
      completionAt: at,
      reopenedAt: isDone ? at : undefined
    }
  }
  if (snooze && 'until' in snooze) {
    next = takeSnooze(next, snooze, behind, {
      now,
      heldSnooze,
      chosenAt: next === row ? chosenAt : 0
    })
  } else if (snooze?.returnedAt !== undefined) {
    // Marked done here before the person woke it elsewhere, while the host was away.
    const isBack = snooze.early && isDone && choice?.state !== 'done'
    next = takeReturn(
      next,
      { ...snooze, returnedAt: snooze.returnedAt },
      behind,
      now,
      isBack ? chosenAt : undefined
    )
  }
  return next === saved ? undefined : next
}

/** The row's snooze, or its end, where the host does not have it yet. */
function reportedSnooze(
  row: SavedThread,
  host: SyncedThread | undefined,
  behind: number,
  { isOpen, now }: Context
): ThreadReport['snooze'] {
  const { snoozedUntil: until, snoozeChangedAt, wokeAt } = row
  const theirs = host?.snooze
  // Done and its Undo end a snooze too, and leave only their own time.
  const changedAt = choiceRevision(row)
  if (row.done || row.archived) {
    return undefined
  }
  if (until !== undefined) {
    // An open thread's snooze and a chat's go to the host as what mutes their alerts.
    const known = theirs && 'until' in theirs && sameSnooze(theirs.until + behind, until)
    return isOpen || row.chat || until <= now || known
      ? undefined
      : { until: until - behind, setAt: changedAt - behind }
  }
  const endedAt = Math.max(changedAt, wokeAt ?? 0)
  const isNews =
    theirs &&
    ('until' in theirs
      ? theirs.setAt + behind < (row.completionAt ?? 0)
      : snoozeChangedAt !== undefined &&
        theirs.returnedAt === undefined &&
        sameSnooze(theirs.endedAt + behind, endedAt))
  return isNews
    ? { endedAt: endedAt - behind, ...(wokeAt === undefined ? { seen: true as const } : {}) }
    : undefined
}

/** What the host lacks of the row, or has older, on the host's clock. */
export function reportToHost(
  row: SavedThread,
  host: SyncedThread | undefined,
  { behind, floor }: Pick<HostThreads, 'behind' | 'floor'>,
  context: Context
): ThreadReport | undefined {
  const { isOpen, now, reopenedAt } = context
  const thread = hostIdentity(row)?.thread
  const usedAt = onHost(row.at, row, behind)
  // The host dropped it to make room, or would.
  const isTooOld =
    (isOpen && row.completionAt !== undefined ? row.completionAt - behind : usedAt) <= floor
  if (!thread || row.pendingClose || (!host && isTooOld)) {
    return undefined
  }
  const known = hostChoice(host, row, behind)
  const own =
    reopenedAt !== undefined && known?.state === 'deleted'
      ? { state: 'open' as const, at: reopenedAt, reopened: true as const }
      : ownChoice(row, behind)
  const isNewer = !!own && !!known && own.at > known.at + behind
  const isNews =
    own &&
    own.state !== known?.state &&
    (known
      ? own.state === 'deleted' || 'reopened' in own || (known.state !== 'deleted' && isNewer)
      : // A closed thread settles after a week on the host too, unless it hears that this one was reopened.
        own.state !== 'open' || !isOpen)
  const isGone = row.deleted || known?.state === 'deleted'
  // Its host lists a chosen thread by this when its agent did not outlive a restart.
  const isChosen =
    own?.state === 'done' || (row.snoozedUntil !== undefined && row.snoozedUntil > now)
  const last =
    (isOpen && (!isChosen || row.chat)) || isGone || host?.last
      ? undefined
      : {
          title: row.title.slice(0, MAX_TITLE_CHARS),
          at: usedAt,
          ...(row.turnSeenHere || !row.turn ? {} : { turn: row.turn })
        }
  const snooze = isGone ? undefined : reportedSnooze(row, host, behind, context)
  return isNews || last || snooze
    ? {
        ...thread,
        ...(isNews ? { choice: { ...own, at: own.at - behind } } : {}),
        ...(last ? { last } : {}),
        ...(snooze ? { snooze } : {})
      }
    : undefined
}
