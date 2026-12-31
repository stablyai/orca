// One account connector's state per host as Orca Cloud reports it (GitHub's link and installs, Linear's
// workspaces): read on demand, shared by every surface for that host, and followed while the owner is
// away on the provider's page. Each connector supplies only how to read it and what a change is.
import { useEffect, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { followProviderReturn } from './browser-return-watch'
import { onBotsChanged } from './bots-changed-window-event'
import {
  connectionReadStamp,
  isConnectionAnswerKept,
  isConnectionReadCurrent,
  type ConnectionAnswer,
  type ConnectionReadStamp,
  type ConnectionSetup
} from './connection-read-reuse'
import { noteConnectorSetup, type SetupConnector } from './connector-setup-open'
import { signedInOrcaAccount } from './signed-in-orca-account'

/** `unchanged`: the last wait ran out with nothing new from the provider. */
export type ConnectorAwait = 'checking' | 'unchanged' | null

/** A running wait, so the surface that started it can stop only its own. */
export type ConnectorWait = { readonly id: number }

export type AwaitConnectorOptions = {
  /** After this long, read every SLOW_POLL_MS unless the owner just came back from the provider. */
  slowAfterMs?: number
}

// A provider sign-in lives 10 minutes; an owner or admin may take longer, and reopening asks again.
const AWAIT_MS = 10 * 60_000
const SLOW_POLL_MS = 30_000

type Host<View> = {
  view: View
  latestRequest: number
  // The newest ask still out; a surface that mounts meanwhile takes its answer instead of asking
  // again, unless something changed since.
  inFlight: { asked: Promise<View>; stamp: ConnectionReadStamp } | null
  /** What the last answer said, and when it was asked for. */
  answer: ConnectionAnswer | null
  awaiting: ConnectorWait | null
  unchanged: boolean
  // The running wait's teardown: its next tick and its return listeners.
  endRunningWait: (() => void) | null
}

// What each connector does when this window's Orca account changes, or its sign-in is lost or comes back,
// behind one store subscription for all.
// Starts on first use, not import: importers may mock the store.
const accountListeners = new Set<() => void>()
let watchedAccount: { shown: string } | null = null

// A lapsed sign-in keeps its account id, so the id alone would miss signing in to it again.
function signInShown(): string {
  const lapsed = useAppStore.getState().orcaProfileAuthStatus?.state === 'reconnect-required'
  return `${lapsed}:${signedInOrcaAccount()}`
}

function watchSignedInAccount(onChanged: () => void): void {
  accountListeners.add(onChanged)
  if (watchedAccount) {
    return
  }
  const watched = { shown: signInShown() }
  watchedAccount = watched
  useAppStore.subscribe(() => {
    const shown = signInShown()
    if (shown !== watched.shown) {
      watched.shown = shown
      accountListeners.forEach((listener) => listener())
    }
  })
}

export function createConnectorHostState<View>({
  loading,
  ask,
  shape,
  returnUrl,
  followBotsSettings,
  setupOf,
  connector,
  onUnused
}: {
  /** Before any answer, and after this window's Orca account or its sign-in changes. */
  loading: View
  /** One read of the host's state; never rejects. */
  ask: (hostId: ExecutionHostId) => Promise<View>
  /** What a link or an install changes; null while there is no answer to compare. */
  shape: (view: View) => string | null
  /** Where the provider's page sends the browser back, read from an answer. */
  returnUrl: (view: View) => string | null
  /** Re-read when the host broadcasts a bot settings change while this returns true. */
  followBotsSettings?: (view: View) => boolean
  /** What an answer from Orca Cloud says of the setup, which decides whether it is shown again
   *  without asking (connection-read-reuse). Absent when the host answers by itself: every show asks. */
  setupOf?: (view: View, hostId: ExecutionHostId) => ConnectionSetup
  /** Whose setups make an answer worth asking for again. */
  connector?: SetupConnector
  /** The last surface that showed this state closed. */
  onUnused?: () => void
}) {
  const hosts = new Map<ExecutionHostId, Host<View>>()
  const listeners = new Set<() => void>()
  const following = new Map<ExecutionHostId, { count: number; stop: () => void }>()
  let waitsStarted = 0

  const hostOf = (hostId: ExecutionHostId): Host<View> => {
    let host = hosts.get(hostId)
    if (!host) {
      host = {
        view: loading,
        latestRequest: 0,
        inFlight: null,
        answer: null,
        awaiting: null,
        unchanged: false,
        endRunningWait: null
      }
      hosts.set(hostId, host)
    }
    return host
  }
  const notify = (): void => listeners.forEach((listener) => listener())

  const read = (hostId: ExecutionHostId): View => hosts.get(hostId)?.view ?? loading

  const askNow = async (hostId: ExecutionHostId, stamp: ConnectionReadStamp): Promise<View> => {
    watchSignedInAccount(accountChanged)
    const host = hostOf(hostId)
    const request = ++host.latestRequest
    const next = await ask(hostId)
    if (request === host.latestRequest) {
      // A later read that finds the change ends an expired wait's "nothing new".
      if (host.unchanged && shape(next) !== shape(host.view)) {
        host.unchanged = false
      }
      host.view = next
      host.answer = setupOf ? { ...stamp, setup: setupOf(next, hostId) } : null
      notify()
    }
    return host.view
  }

  /** Asks the host's cloud again; an answer to an older ask never replaces a newer one. */
  const refresh = (hostId: ExecutionHostId): Promise<View> => {
    const host = hostOf(hostId)
    const stamp = connectionReadStamp(hostId)
    const asked = askNow(hostId, stamp)
    const current = { asked, stamp }
    host.inFlight = current
    void asked.finally(() => {
      if (host.inFlight === current) {
        host.inFlight = null
      }
    })
    return asked
  }

  /** What another of the host's answers says of it, kept as an answer of its own is. */
  const learn = (hostId: ExecutionHostId, view: View): void => {
    const host = hostOf(hostId)
    host.latestRequest++
    host.inFlight = null
    host.view = view
    host.answer = setupOf ? { ...connectionReadStamp(hostId), setup: setupOf(view, hostId) } : null
    notify()
  }

  const readOnShow = (hostId: ExecutionHostId): Promise<View> => {
    const { inFlight, answer, awaiting, unchanged, view } = hostOf(hostId)
    if (inFlight && isConnectionReadCurrent(inFlight.stamp)) {
      return inFlight.asked
    }
    // While a wait runs, or ran out with nothing new, the provider may answer any moment.
    return !awaiting && !unchanged && isConnectionAnswerKept(answer, connector)
      ? Promise.resolve(view)
      : refresh(hostId)
  }

  const subscribe = (listener: () => void): (() => void) => {
    watchSignedInAccount(accountChanged)
    listeners.add(listener)
    return () => {
      if (listeners.delete(listener) && listeners.size === 0) {
        onUnused?.()
      }
    }
  }

  const readAwait = (hostId: ExecutionHostId): ConnectorAwait => {
    const host = hosts.get(hostId)
    return host?.awaiting ? 'checking' : host?.unchanged ? 'unchanged' : null
  }

  const endWait = (host: Host<View>): void => {
    host.endRunningWait?.()
    host.endRunningWait = null
    host.awaiting = null
  }

  /** Whether `wait` is still the one following its host. */
  const isWaitRunning = (hostId: ExecutionHostId, wait: ConnectorWait | null): boolean =>
    wait !== null && wait === hosts.get(hostId)?.awaiting

  /** Stops following the host (only `wait`, when given, if it is still the running one); the last read stays. */
  const stopAwaiting = (hostId: ExecutionHostId, wait?: ConnectorWait | null): void => {
    const host = hosts.get(hostId)
    if (!host || (wait !== undefined && (wait === null || wait !== host.awaiting))) {
      return
    }
    endWait(host)
    host.unchanged = false
    notify()
  }

  /**
   * One sequential poll per host, from any surface, until its link or installs change or the wait
   * expires: every 3 s (or SLOW_POLL_MS past `slowAfterMs`), and at once, then faster for a while, when
   * the owner comes back from the provider (followProviderReturn). A new wait replaces the host's
   * running one, so there is never more than one.
   */
  const awaitChange = (
    hostId: ExecutionHostId,
    waitMs = AWAIT_MS,
    options: AwaitConnectorOptions = {}
  ): ConnectorWait => {
    watchSignedInAccount(accountChanged)
    const host = hostOf(hostId)
    endWait(host)
    const started: ConnectorWait = { id: ++waitsStarted }
    host.awaiting = started
    if (connector) {
      noteConnectorSetup(connector)
    }
    host.unchanged = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let follow: ReturnType<typeof followProviderReturn> | null = null
    host.endRunningWait = () => {
      clearTimeout(timer)
      follow?.stop()
    }
    notify()
    void (async () => {
      const before = shape(host.view) ?? shape(await refresh(hostId))
      const startedAt = Date.now()
      let reading = false
      // A return while a read is out: that read may predate the provider's save, so read once more.
      let readAgain = false
      const check = (): void => {
        if (host.awaiting !== started) {
          return
        }
        if (reading) {
          readAgain = true
          return
        }
        clearTimeout(timer)
        reading = true
        readAgain = false
        void refresh(hostId).then((next) => {
          reading = false
          if (host.awaiting !== started) {
            return
          }
          const same = shape(next) === before
          if (same && readAgain) {
            check()
            return
          }
          if (same && Date.now() < startedAt + waitMs) {
            schedule()
            return
          }
          endWait(host)
          host.unchanged = same
          notify()
        })
      }
      const schedule = (): void => {
        const slow =
          options.slowAfterMs !== undefined && Date.now() - startedAt >= options.slowAfterMs
        timer = setTimeout(check, follow?.delay(slow ? SLOW_POLL_MS : undefined))
      }
      if (host.awaiting === started) {
        follow = followProviderReturn({ returnUrl: returnUrl(host.view), check })
        schedule()
      }
    })()
    return started
  }

  // What was read under another account or sign-in must never show as this window's own host's, and a
  // kept answer must not stand for it: it reads as loading and is asked again, now or when next shown.
  function accountChanged(): void {
    const host = hosts.get(LOCAL_EXECUTION_HOST_ID)
    if (!host) {
      return
    }
    host.latestRequest++
    host.inFlight = null
    host.answer = null
    endWait(host)
    host.unchanged = false
    host.view = loading
    notify()
    if (listeners.size > 0) {
      void refresh(LOCAL_EXECUTION_HOST_ID)
    }
  }

  function followHost(hostId: ExecutionHostId): () => void {
    const entry = following.get(hostId) ?? {
      count: 0,
      stop: onBotsChanged(
        () => {
          if (followBotsSettings?.(read(hostId))) {
            void refresh(hostId)
          }
        },
        hostId,
        { kinds: ['settings'] }
      )
    }
    entry.count += 1
    following.set(hostId, entry)
    return () => {
      entry.count -= 1
      if (entry.count === 0) {
        entry.stop()
        following.delete(hostId)
      }
    }
  }

  return {
    read,
    refresh,
    learn,
    /** The answer still out or kept, else a new ask. */
    readOnShow,
    subscribe,
    /** Lets go of the account when no surface shows this state; false while one does. */
    release: (): boolean => {
      if (listeners.size > 0) {
        return false
      }
      accountListeners.delete(accountChanged)
      return true
    },
    readAwait,
    isWaitRunning,
    stopAwaiting,
    awaitChange,
    /** The last state read, without asking the cloud again (a card on the same page asks). */
    useRead: (hostId: ExecutionHostId): View => useSyncExternalStore(subscribe, () => read(hostId)),
    /** The host's state, asked for when shown unless kept; `shown` false only subscribes. */
    useView: (hostId: ExecutionHostId, shown = true): View => {
      const current = useSyncExternalStore(subscribe, () => read(hostId))
      useEffect(() => {
        if (shown) {
          void readOnShow(hostId)
        }
      }, [hostId, shown])
      useEffect(
        () => (shown && followBotsSettings ? followHost(hostId) : undefined),
        [hostId, shown]
      )
      return current
    },
    /** Whether a change is being waited for on the host, or its last wait found nothing new. */
    useAwait: (hostId: ExecutionHostId): ConnectorAwait =>
      useSyncExternalStore(subscribe, () => readAwait(hostId))
  }
}
