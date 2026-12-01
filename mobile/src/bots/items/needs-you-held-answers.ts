// An answer given on a Needs you row: the row resolves at once and the answer waits out its Undo toast
// before it goes, since no host can take an approval, a comment or a decline back. It goes early when
// another answer replaces the toast, the Items list closes, a row opens what it asked, or the app leaves
// the screen. A send that fails brings the row back with why. A sent one keeps its row hidden while the
// reads still show that same ask, for as long as a fresh read takes to land.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'

/** What the send says went wrong ('' when it said so itself); null once the host took it. */
export type NeedsYouSend = () => Promise<string | null>

type Entry = {
  identity: string
  sent: boolean
  send: NeedsYouSend
  onFailed: (message: string) => void
  timer?: ReturnType<typeof setTimeout>
}

/** As long as the toast with an action shows. */
export const NEEDS_YOU_HOLD_MS = 5_000
// A taken answer changes the host's reads (the item moves on, the chat works): they land well within it.
const SENT_HIDE_MS = 30_000
// An open waits this long at most for the answers it would show to go.
const OPEN_WAIT_MS = 4_000

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
let version = 0
const inFlight = new Set<Promise<void>>()
let appState: { remove: () => void } | undefined
// The latest open waiting on a flush; a newer open or leaving the list replaces it.
let pendingOpen: (() => void) | null = null
// Lists on screen; a failure while none is tells the next one to show.
let owners = 0
const missed: string[] = []

function changed(): void {
  version += 1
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

function commit(key: string): Promise<void> {
  const entry = entries.get(key)
  if (!entry || entry.sent) {
    return Promise.resolve()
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
        if (owners > 0) {
          entry.onFailed(failure)
        } else {
          missed.push(failure)
        }
      }
    })
    .finally(() => inFlight.delete(sending))
  inFlight.add(sending)
  return sending
}

/** Sends every held answer now; resolves once every send in flight has settled. */
export function flushNeedsYouAnswers(): Promise<void> {
  for (const key of entries.keys()) {
    void commit(key)
  }
  return Promise.all(inFlight).then(() => undefined)
}

export function holdNeedsYouAnswer(
  key: string,
  identity: string,
  send: NeedsYouSend,
  onFailed: (message: string) => void
): { undo: () => boolean } {
  // The toast that offered their Undo is replaced.
  void flushNeedsYouAnswers()
  // Leaving the app sends what waits: the page may not come back to send it. Inactive alone (a system
  // sheet over the app) keeps the Undo.
  appState ??= AppState.addEventListener('change', (state) => {
    if (state === 'background') {
      void flushNeedsYouAnswers()
    }
  })
  const entry: Entry = { identity, sent: false, send, onFailed }
  entry.timer = setTimeout(() => void commit(key), NEEDS_YOU_HOLD_MS)
  entries.set(key, entry)
  changed()
  // False once it has gone: nothing can take it back.
  return { undo: () => !entry.sent && drop(key, entry) }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const readVersion = (): number => version

/** Whether a row's ask, as `identity` names it, was answered here and waits or went. */
export function useNeedsYouAnswered(): (key: string, identity: string) => boolean {
  const at = useSyncExternalStore(subscribe, readVersion, readVersion)
  // A new function only when an answer comes or goes, so lists filtered by it keep their identity.
  return useMemo(
    () => (key: string, identity: string) => at >= 0 && entries.get(key)?.identity === identity,
    [at]
  )
}

/** Opens what a row asked once the answers held or going have gone, so it never shows an ask
 *  answered here; only the latest open waits, and at most a few seconds. */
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

/** For the list that owns the rows, while it shows: it tells what failed while no list showed, and
 *  leaving it sends what it holds and drops a waiting open. */
export function useNeedsYouAnswersOwner(
  showing: boolean,
  showToast: (message: string) => void
): void {
  useEffect(() => {
    if (!showing) {
      return
    }
    owners += 1
    const failed = missed.splice(0)
    if (failed.length > 0) {
      showToast(failed.at(-1)!)
    }
    return () => {
      owners -= 1
      pendingOpen = null
      void flushNeedsYouAnswers()
    }
  }, [showing, showToast])
}
