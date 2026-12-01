// An answer given on a Needs you row: the row resolves at once and the answer waits out its Undo toast
// before it goes, since no host can take an approval, a comment or a decline back. It goes early when
// another answer replaces the toast, the list closes, a row opens what it asked, or the app leaves the
// screen. A send that fails brings the row back; a sent one stays hidden until the reads drop its ask.
import { useMemo, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'

/** What the send says went wrong; null once the host took it. */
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

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
let version = 0
const inFlight = new Set<Promise<void>>()
let appState: { remove: () => void } | undefined

function changed(): void {
  version += 1
  listeners.forEach((listener) => listener())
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
      if (failure !== null && entries.get(key) === entry) {
        entries.delete(key)
        changed()
        entry.onFailed(failure)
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
): { undo: () => void } {
  // The toast that offered their Undo is replaced.
  void flushNeedsYouAnswers()
  // Leaving the app sends what waits: the page may not come back to send it.
  appState ??= AppState.addEventListener('change', (state) => {
    if (state !== 'active') {
      void flushNeedsYouAnswers()
    }
  })
  const entry: Entry = { identity, sent: false, send, onFailed }
  entry.timer = setTimeout(() => void commit(key), NEEDS_YOU_HOLD_MS)
  entries.set(key, entry)
  changed()
  return {
    undo: () => {
      if (entries.get(key) === entry && !entry.sent) {
        clearTimeout(entry.timer)
        entries.delete(key)
        changed()
      }
    }
  }
}

/** Forgets sent answers whose asks the reads no longer show as they were. */
export function settleNeedsYouAnswers(shown: ReadonlyMap<string, string>): void {
  let dropped = false
  for (const [key, entry] of entries) {
    if (entry.sent && shown.get(key) !== entry.identity) {
      entries.delete(key)
      dropped = true
    }
  }
  if (dropped) {
    changed()
  }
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

/** Opens what a row asked once its held answer has gone, so it never shows an ask answered here. */
export function afterNeedsYouAnswers(open: () => void): void {
  if (inFlight.size === 0 && [...entries.values()].every((entry) => entry.sent)) {
    open()
    return
  }
  void flushNeedsYouAnswers().then(open)
}
