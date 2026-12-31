// An answer given on a Needs you row, or an item closed here: it waits out its Undo before it goes, since
// no host can take an approval, a comment, a decline or the question a close ends back. An answer turns its
// row into a line with Undo; a close moves its row at once, with Undo in a toast. They go early when the
// list stops showing, a row opens what it asked, or the app goes to the background. A failed send brings
// the row back with why; a sent one keeps it away until the reads move on or a newer approval opens for
// the same worker.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import {
  getWorkerApprovalStreamsVersion,
  openWorkerApprovalsForDispatch,
  subscribeWorkerApprovalStreams
} from './worker-approval-stream-store'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'
import { useBackClaim } from '../../navigation/use-back-claim'

/** What went wrong ('' when the send said so itself); null once the host took it. `now`: the page may be
 *  about to close, so a send whose host checks the question itself posts without reading it again. */
export type NeedsYouSend = (now: boolean) => Promise<string | null>

/** Identifies a specific worker approval so a second prompt at the same timestamp shows immediately. */
type HeldWorkerApproval = {
  approvalId: string
  coordinatorSessionId: string
  dispatchId: string
}

export type HoldNeedsYouAnswerOptions = {
  workerApproval?: HeldWorkerApproval
  /** A question's answer, for the places that show the question itself. */
  text?: string
  /** Its question's card says why it didn't go, whenever that card is next on screen; no toast does. */
  keepsFailure?: boolean
}

/** An answer given here, until the host's read shows it; `undo` is null once it has gone. */
export type HeldAnswer = { text: string; undo: (() => boolean) | null }

/** Names one item's question wherever it is asked: the Items list, its page and its chat. */
export const needsYouQuestionKey = (uid: string, questionId: string): string =>
  `item:${uid}@${questionId}`

/** Holds one answer: what its line says, and the send that goes once its Undo has passed. */
export type NeedsYouAnswer = (
  says: string,
  send: NeedsYouSend,
  options?: HoldNeedsYouAnswerOptions
) => void

export type NeedsYouWorkerTarget = { coordinator: string; dispatchId: string }

/** An answer that can still be taken back, for the line in its row's place. */
export type HeldNeedsYouLine = { id: string; says: string; undo: () => boolean }

/** How a close held here leaves its item. `landed`: its number among the closes the host took; a read
 *  asked for before then still says open. */
type HeldItemClose = { status: 'done' | 'canceled'; at: number; landed: number | null }
/** One host's, by item: two hosts can hold the same ids. */
export type HeldItemCloses = ReadonlyMap<string, HeldItemClose>

type Entry = {
  askKey: string
  sent: boolean
  send: NeedsYouSend
  timer?: ReturnType<typeof setTimeout>
  workerApproval?: HeldWorkerApproval
  line?: HeldNeedsYouLine
  answer?: HeldAnswer
  keepsFailure?: boolean
  close?: HeldItemClose & { hostKey: string; uids: readonly string[] }
}

type HeldSnapshot = {
  direct: ReadonlySet<string>
  workerApprovals: ReadonlyMap<string, ReadonlySet<string>>
  lines: ReadonlyMap<string, readonly HeldNeedsYouLine[]>
  answers: ReadonlyMap<string, HeldAnswer>
}

/** As long as a toast with an action shows. */
export const NEEDS_YOU_HOLD_MS = 5_000
// A taken answer changes the host's reads (the item moves on, the chat works) well within this.
const SENT_HIDE_MS = 30_000
const SEND_WAIT_MS = 4_000

const EMPTY_STRING_SET: ReadonlySet<string> = new Set()
const NO_CLOSES: HeldItemCloses = new Map()
const entries = new Map<string, Entry>()
let heldSnapshot: HeldSnapshot = {
  direct: new Set(),
  workerApprovals: new Map(),
  lines: new Map(),
  answers: new Map()
}
let heldCloses: ReadonlyMap<string, HeldItemCloses> = new Map()
const failures = new Map<string, string>()
let held = 0
let landings = 0
// The closes that had landed as each item was asked for, noted while any is held.
const landedByRead = new WeakMap<BotItem, number>()
let heldCoordinators: readonly string[] = []
const listeners = createListenerSet()
const inFlight = new Set<Promise<void>>()
const closesInFlight = new Set<Promise<void>>()
let appState: unknown
let pendingOpen: (() => void) | null = null
// The lists showing, latest last; a failure while none shows waits.
const owners: ((message: string) => void)[] = []
let missed: string | null = null

function changed(): void {
  const direct = new Set<string>()
  const workerApprovals = new Map<string, Set<string>>()
  const lines = new Map<string, HeldNeedsYouLine[]>()
  const answers = new Map<string, HeldAnswer>()
  const closes = new Map<string, Map<string, HeldItemClose>>()
  const coordinators = new Set<string>()
  for (const { askKey, sent, line, answer, workerApproval, close } of entries.values()) {
    if (answer) {
      answers.set(askKey, answer)
    }
    if (line && !sent) {
      lines.set(askKey, [...(lines.get(askKey) ?? []), line])
    }
    if (close) {
      const ofHost = closes.get(close.hostKey) ?? new Map<string, HeldItemClose>()
      closes.set(close.hostKey, ofHost)
      for (const uid of close.uids) {
        ofHost.set(uid, { ...close })
      }
    } else if (workerApproval) {
      let ids = workerApprovals.get(askKey)
      if (!ids) {
        ids = new Set()
        workerApprovals.set(askKey, ids)
      }
      ids.add(workerApproval.approvalId)
      coordinators.add(workerApproval.coordinatorSessionId)
    } else {
      direct.add(askKey)
    }
  }
  heldSnapshot = { direct, workerApprovals, lines, answers }
  heldCloses = closes
  const nextCoordinators = [...coordinators]
  if (
    nextCoordinators.length !== heldCoordinators.length ||
    nextCoordinators.some((id, index) => id !== heldCoordinators[index])
  ) {
    heldCoordinators = nextCoordinators
  }
  listeners.notify()
}

function drop(entryKey: string, entry: Entry): boolean {
  if (entries.get(entryKey) !== entry) {
    return false
  }
  clearTimeout(entry.timer)
  entries.delete(entryKey)
  changed()
  return true
}

function commit(entryKey: string, entry: Entry, now = false): void {
  if (entry.sent) {
    return
  }
  clearTimeout(entry.timer)
  entry.sent = true
  if (entry.answer) {
    entry.answer = { ...entry.answer, undo: null }
  }
  changed()
  const sending = entry
    .send(now)
    .catch((error: unknown) => errorMessage(error))
    .then((failure) => {
      if (failure === null) {
        if (entry.close) {
          entry.close.landed = ++landings
          changed()
        }
        entry.timer = setTimeout(() => drop(entryKey, entry), SENT_HIDE_MS)
      } else if (entry.keepsFailure) {
        failures.set(entry.askKey, failure)
        drop(entryKey, entry)
      } else if (drop(entryKey, entry) && failure) {
        const show = owners.at(-1)
        if (show) {
          show(failure)
        } else {
          missed = failure
        }
      }
    })
    .finally(() => {
      inFlight.delete(sending)
      closesInFlight.delete(sending)
    })
  inFlight.add(sending)
  if (entry.close) {
    closesInFlight.add(sending)
  }
}

/** Sends every held answer now; resolves once every send in flight has settled. */
export function flushNeedsYouAnswers(now = false): Promise<void> {
  entries.forEach((entry, entryKey) => commit(entryKey, entry, now))
  return Promise.all(inFlight).then(() => undefined)
}

/** Before a later write: an answer picked first reaches the host first. Waits at most a few seconds. */
export function sendAnswersFirst(): Promise<void> {
  const wait = new Promise<void>((resolve) => setTimeout(resolve, SEND_WAIT_MS))
  return Promise.race([flushNeedsYouAnswers(true), wait])
}

/** Sends the close still held, so a later write to its items lands on top of it. */
export async function sendHeldCloses(): Promise<void> {
  entries.forEach((entry, entryKey) => entry.close && commit(entryKey, entry))
  await Promise.all(closesInFlight)
}

function hold(entryKey: string, entry: Entry): void {
  // Inactive alone (a system sheet over the app) keeps the Undo.
  appState ??= AppState.addEventListener('change', (state) => {
    if (state === 'background') {
      void flushNeedsYouAnswers(true)
    }
  })
  clearTimeout(entries.get(entryKey)?.timer)
  entry.timer = setTimeout(() => commit(entryKey, entry), NEEDS_YOU_HOLD_MS)
  entries.set(entryKey, entry)
  changed()
}

/** `key` names the ask answered; false from `undo` once it has gone. */
export function holdNeedsYouAnswer(
  key: string,
  says: string,
  send: NeedsYouSend,
  { workerApproval, text, keepsFailure }: HoldNeedsYouAnswerOptions = {}
): HeldNeedsYouLine {
  const id = workerApproval ? `${key}#${workerApproval.approvalId}` : key
  const line = { id, says, undo: () => !entry.sent && drop(id, entry) }
  const entry: Entry = {
    askKey: key,
    sent: false,
    send,
    line,
    keepsFailure,
    ...(text === undefined ? {} : { answer: { text, undo: line.undo } }),
    ...(workerApproval ? { workerApproval } : {})
  }
  failures.delete(key)
  hold(id, entry)
  return line
}

/** Closes items here at once and tells the host once the toast's Undo has passed. */
export function holdItemsClose(
  hostKey: string,
  items: readonly BotItem[],
  status: HeldItemClose['status'],
  send: NeedsYouSend
): { undo: () => boolean } {
  // Its toast takes the place of the last close's, and that one's Undo with it.
  void sendHeldCloses()
  const uids = items.map(({ uid }) => uid)
  // Its own entry each time: the last close of the same items can still be on its way.
  const id = `close:${++held}`
  const close = { hostKey, uids, status, at: Date.now(), landed: null }
  const entry: Entry = { askKey: id, sent: false, send, close }
  hold(id, entry)
  return { undo: () => !entry.sent && drop(id, entry) }
}

/** The item as a close held here leaves it, until a read past the close says how it stands. */
export function withHeldClose(item: BotItem, closes: HeldItemCloses): BotItem {
  const close = closes.get(item.uid)
  return close && (close.landed === null || (landedByRead.get(item) ?? 0) < close.landed)
    ? { ...item, status: close.status, closedAt: close.at, lastActivityAt: close.at }
    : item
}

/** Call as a read of items starts, and the result with what it brought. */
export function noteItemsRead(): (items: readonly BotItem[]) => void {
  const landed = heldCloses.size > 0 ? landings : 0
  return (items) => {
    if (landed > 0) {
      items.forEach((item) => landedByRead.set(item, landed))
    }
  }
}

export function useHeldItemCloses(hostKey: string): HeldItemCloses {
  const read = () => heldCloses.get(hostKey) ?? NO_CLOSES
  return useSyncExternalStore(listeners.subscribe, read, read)
}

const readHeldCoordinators = (): readonly string[] => heldCoordinators

/** True while an ask is hidden by a held/sent answer; a worker with another open approval shows immediately. */
export function isNeedsYouAskHidden(
  askKey: string,
  worker: NeedsYouWorkerTarget | null,
  snapshot: HeldSnapshot = heldSnapshot
): boolean {
  if (snapshot.direct.has(askKey)) {
    return true
  }
  const heldIds = snapshot.workerApprovals.get(askKey)
  if (!heldIds || heldIds.size === 0) {
    return false
  }
  if (!worker) {
    return true
  }
  const open = openWorkerApprovalsForDispatch(worker.coordinator, worker.dispatchId)
  return !open.some(({ approval }) => !heldIds.has(approval.approvalId))
}

function subscribeWithWorkers(listener: () => void): () => void {
  const stop = listeners.subscribe(listener)
  const stopWorkers = subscribeWorkerApprovalStreams(() => {
    if (heldSnapshot.workerApprovals.size) {
      listener()
    }
  })
  return () => {
    stop()
    stopWorkers()
  }
}

// A prompt can change without changing which rows are visible.
function createUnansweredReader<T>(
  list: readonly T[],
  keyOf: (entry: T) => string,
  workerOf: ((entry: T) => NeedsYouWorkerTarget | null) | undefined,
  keepsLines: boolean
): () => readonly T[] {
  let previous: HeldSnapshot | undefined
  let workerVersion: number | undefined
  let visible = list
  return () => {
    const held = heldSnapshot
    if (
      previous === held &&
      (workerVersion === undefined || workerVersion === getWorkerApprovalStreamsVersion())
    ) {
      return visible
    }

    let watchesWorker = false
    const shown =
      held.direct.size === 0 && held.workerApprovals.size === 0
        ? list
        : list.filter((entry) => {
            const key = keyOf(entry)
            const worker = workerOf && held.workerApprovals.has(key) ? workerOf(entry) : null
            watchesWorker ||= worker !== null
            return (keepsLines && held.lines.has(key)) || !isNeedsYouAskHidden(key, worker, held)
          })
    previous = held
    workerVersion = watchesWorker ? getWorkerApprovalStreamsVersion() : undefined
    if (shown.length === list.length) {
      visible = list
    } else if (
      shown.length !== visible.length ||
      shown.some((entry, i) => !Object.is(entry, visible[i]))
    ) {
      visible = shown
    }
    return visible
  }
}

/** `list` less the asks answered here; the same array while none of them is. `keepsLines`: with those
 *  whose line still shows, for the list that draws it. */
export function useNeedsYouUnanswered<T>(
  list: readonly T[],
  keyOf: (entry: T) => string,
  workerOf?: (entry: T) => NeedsYouWorkerTarget | null,
  keepsLines = false
): readonly T[] {
  const read = useMemo(
    () => createUnansweredReader(list, keyOf, workerOf, keepsLines),
    [list, keyOf, workerOf, keepsLines]
  )
  return useSyncExternalStore(workerOf ? subscribeWithWorkers : listeners.subscribe, read, read)
}

/** Each ask's answers that can still be taken back, by its key. */
export function useHeldNeedsYouLines(): HeldSnapshot['lines'] {
  const read = () => heldSnapshot.lines
  return useSyncExternalStore(listeners.subscribe, read, read)
}

/** The answer given here to the question `key` names, until its reads move on. */
export function useHeldAnswer(key: string): HeldAnswer | null {
  const read = () => heldSnapshot.answers.get(key) ?? null
  return useSyncExternalStore(listeners.subscribe, read, read)
}

/** Why the last answer to the question `key` names didn't go; see `keepsFailure`. */
export function useHeldAnswerFailure(key: string): string | null {
  const read = () => failures.get(key) ?? null
  return useSyncExternalStore(listeners.subscribe, read, read)
}

export function forgetHeldAnswerFailure(key: string): void {
  if (failures.delete(key)) {
    listeners.notify()
  }
}

/** Approval ids currently held or recently sent for a worker row's ask key. */
export function useHeldWorkerApprovalIds(askKey: string): ReadonlySet<string> {
  const read = () => heldSnapshot.workerApprovals.get(askKey) ?? EMPTY_STRING_SET
  return useSyncExternalStore(listeners.subscribe, read, read)
}

/** Coordinator sessions with an active held/sent worker approval, so a follow-up prompt is seen at once. */
export function useHeldWorkerApprovalCoordinators(): readonly string[] {
  return useSyncExternalStore(listeners.subscribe, readHeldCoordinators, readHeldCoordinators)
}

/** Opens what a row asked once the answers held or going have gone, so it never shows one answered
 *  here; only the latest open waits, and at most a few seconds. */
export function afterNeedsYouAnswers(open: () => void): void {
  if (inFlight.size === 0 && [...entries.values()].every(({ sent }) => sent)) {
    pendingOpen = null
    open()
    return
  }
  pendingOpen = open
  void sendAnswersFirst().then(() => {
    if (pendingOpen === open) {
      pendingOpen = null
      open()
    }
  })
}

/** For a list that shows the rows, while it shows: failures go to its toast, and leaving it sends what
 *  is held and drops a waiting open. */
export function useNeedsYouAnswersOwner(
  showing: boolean,
  showToast: (message: string) => void
): void {
  useEffect(() => {
    if (!showing) {
      return
    }
    owners.push(showToast)
    if (missed !== null) {
      showToast(missed)
      missed = null
    }
    return () => {
      const index = owners.indexOf(showToast)
      if (index !== -1) {
        owners.splice(index, 1)
      }
      pendingOpen = null
      void flushNeedsYouAnswers(true)
    }
  }, [showing, showToast])
  useSendHeldBeforeLeaving(showing)
}

/** Back from the page's first screen can close the page before an effect runs: what is held goes first. */
export function useSendHeldBeforeLeaving(showing: boolean): void {
  const read = () => heldSnapshot.lines.size > 0
  const holding = useSyncExternalStore(listeners.subscribe, read, read)
  useBackClaim(
    showing && holding
      ? () => {
          void flushNeedsYouAnswers(true)
          return false
        }
      : null,
    'default-pop'
  )
}
