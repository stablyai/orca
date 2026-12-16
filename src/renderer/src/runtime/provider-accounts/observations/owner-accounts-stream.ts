import {
  watchProviderAccounts,
  type ProviderAccountsSnapshot
} from './runtime-provider-accounts-client'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  ACCOUNTS_MANAGED_BY_DESKTOP_ERROR_CODE,
  isHostAccountsManagedByDesktopMessage
} from '../../../../../shared/agent-launch/startup/host-account-launch-env'

// Why: older hosts never poll for a paired stream, so a long-lived one would freeze the meters.
const STALE_REOPEN_MS = 5 * 60_000
const RECONNECT_DELAY_MS = 5_000
const MAX_CACHED_HOSTS = 16

/** A host that answers without usage is reachable, so "cannot reach" would be false. */
export type OwnerAccountsFailure =
  | 'unreachable'
  | 'usage-not-published'
  | 'accounts-managed-by-desktop'

/** What a host last published about its accounts and usage, and whether it still vouches for it. */
export type OwnerAccountsState = {
  snapshot: ProviderAccountsSnapshot | null
  failure: OwnerAccountsFailure | null
}

export type OwnerAccountsKey = string | null

type Stream = {
  state: OwnerAccountsState | null
  revision: number
  live: boolean
  listeners: Set<() => void>
  close: () => void
}
type CachedOwnerState = { state: OwnerAccountsState; cachedAt: number }

// One accounts stream per host, shared by every reader while mounted; bounded cache prevents empty-bar flashes across focus switches.
const streams = new Map<OwnerAccountsKey, Stream>()
const lastKnownStates = new Map<OwnerAccountsKey, CachedOwnerState>()

function readCachedState(environmentId: OwnerAccountsKey): OwnerAccountsState | null {
  const entry = lastKnownStates.get(environmentId)
  if (!entry) {
    return null
  }
  if (Date.now() - entry.cachedAt > STALE_REOPEN_MS) {
    lastKnownStates.delete(environmentId)
    return null
  }
  return entry.state
}

function rememberCachedState(environmentId: OwnerAccountsKey, state: OwnerAccountsState): void {
  if (state.failure !== null || state.snapshot === null) {
    lastKnownStates.delete(environmentId)
    return
  }
  lastKnownStates.delete(environmentId)
  lastKnownStates.set(environmentId, { state, cachedAt: Date.now() })
  if (lastKnownStates.size > MAX_CACHED_HOSTS) {
    const oldest = lastKnownStates.keys().next().value
    if (oldest !== undefined) {
      lastKnownStates.delete(oldest)
    }
  }
}

function isAccountsManagedByDesktopError(error: unknown): boolean {
  if (hasRuntimeRpcErrorCode(error, ACCOUNTS_MANAGED_BY_DESKTOP_ERROR_CODE)) {
    return true
  }
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : typeof error === 'object' &&
            error !== null &&
            'message' in error &&
            typeof error.message === 'string'
          ? error.message
          : ''
  return message.length > 0 && isHostAccountsManagedByDesktopMessage(message)
}

function publish(environmentId: OwnerAccountsKey, stream: Stream, state: OwnerAccountsState): void {
  stream.state = state
  stream.revision += 1
  stream.live = state.failure === null && state.snapshot !== null
  rememberCachedState(environmentId, state)
  stream.listeners.forEach((listener) => listener())
}

function snapshotState(snapshot: ProviderAccountsSnapshot): OwnerAccountsState {
  // Why: a host that predates published usage answers without it; say so, never spin, and keep its roster.
  return { snapshot, failure: snapshot.rateLimits ? null : 'usage-not-published' }
}

function connect(environmentId: OwnerAccountsKey, stream: Stream): void {
  let closed = false
  const timers: ReturnType<typeof setTimeout>[] = []
  // Each open makes the host refresh stale usage.
  const reopen = (): void => {
    if (!closed) {
      stop()
      connect(environmentId, stream)
    }
  }
  const lost = (): void => {
    if (!closed) {
      // Why: losing contact must not erase what the host already vouched for.
      publish(environmentId, stream, {
        snapshot: stream.state?.snapshot ?? null,
        failure: 'unreachable'
      })
      timers.push(setTimeout(reopen, RECONNECT_DELAY_MS))
    }
  }
  const managedByDesktop = (): void => {
    if (!closed) {
      // Stop polling: this WSL runtime delegates account ownership to its managing desktop.
      stop()
      publish(environmentId, stream, { snapshot: null, failure: 'accounts-managed-by-desktop' })
    }
  }
  timers.push(setTimeout(reopen, STALE_REOPEN_MS))
  const watcher = watchProviderAccounts(
    environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
    {
      onSnapshot: (snapshot) => {
        if (!closed) {
          publish(environmentId, stream, snapshotState(snapshot))
        }
      },
      // Why: timeout, closed stream and RPC failure all mean the owner's usage is unverifiable.
      onError: (error) => {
        if (isAccountsManagedByDesktopError(error)) {
          managedByDesktop()
          return
        }
        lost()
      },
      onClosedAfterSnapshot: lost
    },
    { liveLocalUsage: true }
  )
  const stop = (): void => {
    closed = true
    timers.forEach(clearTimeout)
    watcher.close()
  }
  stream.close = stop
}

export function subscribeOwnerAccounts(
  environmentId: OwnerAccountsKey,
  listener: () => void
): () => void {
  let stream = streams.get(environmentId)
  if (!stream) {
    stream = {
      state: readCachedState(environmentId),
      live: false,
      revision: 0,
      listeners: new Set(),
      close: () => {}
    }
    streams.set(environmentId, stream)
    connect(environmentId, stream)
  }
  const current = stream
  current.listeners.add(listener)
  return () => {
    current.listeners.delete(listener)
    if (current.listeners.size === 0 && streams.get(environmentId) === current) {
      // Only extend TTL on leave when this stream actually received a live snapshot from the host.
      if (current.live && current.state?.failure === null && current.state.snapshot !== null) {
        rememberCachedState(environmentId, current.state)
      }
      streams.delete(environmentId)
      current.close()
    }
  }
}

export function readOwnerAccounts(environmentId: OwnerAccountsKey): OwnerAccountsState | null {
  return streams.get(environmentId)?.state ?? readCachedState(environmentId)
}

export type OwnerAccountsStreamToken = { stream: Stream; revision: number }

export function currentOwnerAccountsStream(
  environmentId: OwnerAccountsKey
): OwnerAccountsStreamToken | null {
  const stream = streams.get(environmentId)
  return stream ? { stream, revision: stream.revision } : null
}

// Bind a direct refresh to the original subscription and its last observation.
export function applyOwnerAccountsSnapshot(
  environmentId: OwnerAccountsKey,
  snapshot: ProviderAccountsSnapshot,
  startedOn: OwnerAccountsStreamToken | null
): void {
  const stream = streams.get(environmentId)
  if (stream && stream === startedOn?.stream && stream.revision === startedOn.revision) {
    publish(environmentId, stream, snapshotState(snapshot))
  }
}
