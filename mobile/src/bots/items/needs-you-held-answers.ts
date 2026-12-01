// An answer given on a Needs you row: the row hides at once and the answer waits out its Undo toast,
// since no host can take an approval, a comment or a decline back. It goes early when another answer is
// held, the list stops showing, a row opens what it asked, or the app goes to the background. A failed
// send brings the row back with why; a sent one keeps it hidden until the reads move on.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'

/** What went wrong ('' when the send said so itself); null once the host took it. */
export type NeedsYouSend = () => Promise<string | null>

/** Holds one answer: what its toast says, and the send that goes once its Undo has passed. */
export type NeedsYouAnswer = (toast: string, send: NeedsYouSend) => void

type Entry = { sent: boolean; send: NeedsYouSend; timer?: ReturnType<typeof setTimeout> }

/** As long as a toast with an action shows. */
export const NEEDS_YOU_HOLD_MS = 5_000
// A taken answer changes the host's reads (the item moves on, the chat works) well within this.
const SENT_HIDE_MS = 30_000
const OPEN_WAIT_MS = 4_000

const entries = new Map<string, Entry>()
let held: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
const inFlight = new Set<Promise<void>>()
let appState: unknown
let pendingOpen: (() => void) | null = null
// The lists showing, latest last; a failure while none shows waits for the next one.
const owners: ((message: string) => void)[] = []
let missed: string | null = null

function changed(): void {
  held = new Set(entries.keys())
  listeners.forEach((listener) => listener())
}

function drop(key: string, entry: Entry): boolean {
  if (entries.get(key) !== entry) {
    return false
  }
  clearTimeout(entry.timer)
  entries.delete(key)
  changed()
  return true
}

function commit(key: string, entry: Entry): void {
  if (entry.sent) {
    return
  }
  clearTimeout(entry.timer)
  entry.sent = true
  const sending = entry
    .send()
    .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
    .then((failure) => {
      if (failure === null) {
        entry.timer = setTimeout(() => drop(key, entry), SENT_HIDE_MS)
      } else if (drop(key, entry) && failure) {
        const show = owners.at(-1)
        if (show) {
          show(failure)
        } else {
          missed = failure
        }
      }
    })
    .finally(() => inFlight.delete(sending))
  inFlight.add(sending)
}

/** Sends every held answer now; resolves once every send in flight has settled. */
export function flushNeedsYouAnswers(): Promise<void> {
  entries.forEach((entry, key) => commit(key, entry))
  return Promise.all(inFlight).then(() => undefined)
}

/** `key` names the ask answered; false from `undo` once it has gone. */
export function holdNeedsYouAnswer(key: string, send: NeedsYouSend): { undo: () => boolean } {
  // The toast that offered their Undo is replaced.
  void flushNeedsYouAnswers()
  // Inactive alone (a system sheet over the app) keeps the Undo.
  appState ??= AppState.addEventListener('change', (state) => {
    if (state === 'background') {
      void flushNeedsYouAnswers()
    }
  })
  const entry: Entry = { sent: false, send }
  entry.timer = setTimeout(() => commit(key, entry), NEEDS_YOU_HOLD_MS)
  entries.set(key, entry)
  changed()
  return { undo: () => !entry.sent && drop(key, entry) }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const readHeld = (): ReadonlySet<string> => held

/** `list` less the asks answered here; the same array while none of them is. */
export function useNeedsYouUnanswered<T>(
  list: readonly T[],
  keyOf: (entry: T) => string
): readonly T[] {
  const answered = useSyncExternalStore(subscribe, readHeld, readHeld)
  return useMemo(() => {
    const shown = list.filter((entry) => !answered.has(keyOf(entry)))
    return shown.length === list.length ? list : shown
  }, [list, keyOf, answered])
}

/** Opens what a row asked once the answers held or going have gone, so it never shows one answered
 *  here; only the latest open waits, and at most a few seconds. */
export function afterNeedsYouAnswers(open: () => void): void {
  if (inFlight.size === 0 && [...entries.values()].every((entry) => entry.sent)) {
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
    if (missed !== null) {
      showToast(missed)
      missed = null
    }
    return () => {
      owners.splice(owners.indexOf(showToast), 1)
      pendingOpen = null
      void flushNeedsYouAnswers()
    }
  }, [showing, showToast])
}
