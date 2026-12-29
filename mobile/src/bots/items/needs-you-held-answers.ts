// An answer given on a Needs you row: the row hides at once and the answer waits out its Undo toast,
// since no host can take an approval, a comment or a decline back. It goes early when another answer is
// held, the list stops showing, a row opens what it asked, or the app goes to the background. A failed
// send brings the row back with why; a sent one keeps it hidden until the reads move on or a newer
// approval opens for the same worker.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import {
  getWorkerApprovalStreamsVersion,
  openWorkerApprovalsForDispatch,
  subscribeWorkerApprovalStreams
} from './worker-approval-stream-store'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import { errorMessage } from '../../../../src/shared/errors/error-message'

/** What went wrong ('' when the send said so itself); null once the host took it. */
export type NeedsYouSend = () => Promise<string | null>

/** Identifies a specific worker approval so a second prompt at the same timestamp shows immediately. */
export type HeldWorkerApproval = {
  approvalId: string
  coordinatorSessionId: string
  dispatchId: string
}

export type HoldNeedsYouAnswerOptions = {
  workerApproval?: HeldWorkerApproval
}

/** Holds one answer: what its toast says, and the send that goes once its Undo has passed. */
export type NeedsYouAnswer = (
  toast: string,
  send: NeedsYouSend,
  options?: HoldNeedsYouAnswerOptions
) => void

export type NeedsYouWorkerTarget = { coordinator: string; dispatchId: string }

type Entry = {
  askKey: string
  sent: boolean
  send: NeedsYouSend
  timer?: ReturnType<typeof setTimeout>
  workerApproval?: HeldWorkerApproval
}

type HeldSnapshot = {
  direct: ReadonlySet<string>
  workerApprovals: ReadonlyMap<string, ReadonlySet<string>>
}

/** As long as a toast with an action shows. */
export const NEEDS_YOU_HOLD_MS = 5_000
// A taken answer changes the host's reads (the item moves on, the chat works) well within this.
const SENT_HIDE_MS = 30_000
const OPEN_WAIT_MS = 4_000

const EMPTY_STRING_SET: ReadonlySet<string> = new Set()
const entries = new Map<string, Entry>()
let heldSnapshot: HeldSnapshot = { direct: new Set(), workerApprovals: new Map() }
let heldCoordinators: readonly string[] = []
const listeners = createListenerSet()
const inFlight = new Set<Promise<void>>()
let appState: unknown
let pendingOpen: (() => void) | null = null
// The lists showing, latest last; a failure while none shows or while another Undo is active waits.
const owners: ((message: string) => void)[] = []
let missed: string | null = null
let holding = false

function hasUnsentEntries(): boolean {
  for (const entry of entries.values()) {
    if (!entry.sent) {
      return true
    }
  }
  return false
}

function deliverDeferredFailure(): void {
  if (missed === null || holding || hasUnsentEntries()) {
    return
  }
  const show = owners.at(-1)
  if (show) {
    const message = missed
    missed = null
    show(message)
  }
}

function changed(): void {
  const direct = new Set<string>()
  const workerApprovals = new Map<string, Set<string>>()
  const coordinators = new Set<string>()
  for (const entry of entries.values()) {
    if (entry.workerApproval) {
      let ids = workerApprovals.get(entry.askKey)
      if (!ids) {
        ids = new Set()
        workerApprovals.set(entry.askKey, ids)
      }
      ids.add(entry.workerApproval.approvalId)
      coordinators.add(entry.workerApproval.coordinatorSessionId)
    } else {
      direct.add(entry.askKey)
    }
  }
  heldSnapshot = { direct, workerApprovals }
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

function commit(entryKey: string, entry: Entry): void {
  if (entry.sent) {
    return
  }
  clearTimeout(entry.timer)
  entry.sent = true
  // Once no unsent Undo window remains, surface any failure deferred from an earlier flushed answer.
  deliverDeferredFailure()
  const sending = entry
    .send()
    .catch((error: unknown) => errorMessage(error))
    .then((failure) => {
      if (failure === null) {
        entry.timer = setTimeout(() => drop(entryKey, entry), SENT_HIDE_MS)
      } else if (drop(entryKey, entry) && failure) {
        if (holding || hasUnsentEntries()) {
          missed = failure
        } else {
          const show = owners.at(-1)
          if (show) {
            show(failure)
          } else {
            missed = failure
          }
        }
      }
    })
    .finally(() => inFlight.delete(sending))
  inFlight.add(sending)
}

/** Sends every held answer now; resolves once every send in flight has settled. */
export function flushNeedsYouAnswers(): Promise<void> {
  entries.forEach((entry, entryKey) => commit(entryKey, entry))
  return Promise.all(inFlight).then(() => undefined)
}

/** `key` names the ask answered; false from `undo` once it has gone. */
export function holdNeedsYouAnswer(
  key: string,
  send: NeedsYouSend,
  options?: HoldNeedsYouAnswerOptions
): { undo: () => boolean } {
  const entryKey = options?.workerApproval ? `${key}#${options.workerApproval.approvalId}` : key
  holding = true
  let entry: Entry
  try {
    // The toast that offered their Undo is replaced.
    void flushNeedsYouAnswers()
    // Inactive alone (a system sheet over the app) keeps the Undo.
    appState ??= AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        void flushNeedsYouAnswers()
      }
    })
    const prior = entries.get(entryKey)
    if (prior) {
      clearTimeout(prior.timer)
    }
    entry = { askKey: key, sent: false, send, workerApproval: options?.workerApproval }
    entry.timer = setTimeout(() => commit(entryKey, entry), NEEDS_YOU_HOLD_MS)
    entries.set(entryKey, entry)
    changed()
  } finally {
    holding = false
  }
  return {
    undo: () => {
      if (entry.sent || !drop(entryKey, entry)) {
        return false
      }
      deliverDeferredFailure()
      return true
    }
  }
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
  workerOf?: (entry: T) => NeedsYouWorkerTarget | null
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
            return !isNeedsYouAskHidden(key, worker, held)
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

/** `list` less the asks answered here; the same array while none of them is. */
export function useNeedsYouUnanswered<T>(
  list: readonly T[],
  keyOf: (entry: T) => string,
  workerOf?: (entry: T) => NeedsYouWorkerTarget | null
): readonly T[] {
  const read = useMemo(() => createUnansweredReader(list, keyOf, workerOf), [list, keyOf, workerOf])
  return useSyncExternalStore(workerOf ? subscribeWithWorkers : listeners.subscribe, read, read)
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
  if (inFlight.size === 0 && !hasUnsentEntries()) {
    pendingOpen = null
    open()
    return
  }
  pendingOpen = open
  const wait = new Promise<void>((resolve) => setTimeout(resolve, OPEN_WAIT_MS))
  void Promise.race([flushNeedsYouAnswers(), wait]).then(() => {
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
    deliverDeferredFailure()
    return () => {
      const index = owners.indexOf(showToast)
      if (index !== -1) {
        owners.splice(index, 1)
      }
      pendingOpen = null
      void flushNeedsYouAnswers()
    }
  }, [showing, showToast])
}
