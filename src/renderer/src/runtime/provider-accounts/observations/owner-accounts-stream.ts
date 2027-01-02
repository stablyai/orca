import {
  watchProviderAccounts,
  type ProviderAccountsSnapshot
} from './runtime-provider-accounts-client'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider
} from '#shared/agent-accounts/automatic-switch-providers'
import { isSharedBotEnvironment } from '@/runtime/hosts/shared-bot-hosts/shared-bot-environment'
import { hostWindowEvent } from '@/lib/host-window-event'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { PausedAccounts } from '#shared/settings/paused-accounts'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  ACCOUNTS_MANAGED_BY_DESKTOP_ERROR_CODE,
  isHostAccountsManagedByDesktopMessage
} from '#shared/agent-launch/startup/host-account-launch-env'

// Why: older hosts never poll for a paired stream, so a long-lived one would freeze the meters.
const STALE_REOPEN_MS = 5 * 60_000
const RECONNECT_DELAY_MS = 5_000
const MAX_CACHED_HOSTS = 16

/** A host that answers without usage is reachable, so "cannot reach" would be false. */
export type OwnerAccountsFailure =
  | 'unreachable'
  | 'usage-not-published'
  | 'accounts-managed-by-desktop'

export type PausedAccountLookup = Partial<
  Record<AutomaticAccountSwitchProvider, ReadonlySet<string>>
>

export function indexPausedAccounts(pausedAccounts: PausedAccounts): PausedAccountLookup {
  const lookup: PausedAccountLookup = {}
  for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
    const ids = pausedAccounts[provider]
    if (ids?.length) {
      lookup[provider] = new Set(ids)
    }
  }
  return lookup
}

/** What a host last published about its accounts and usage, and whether it still vouches for it. */
export type OwnerAccountsState = {
  snapshot: ProviderAccountsSnapshot | null
  failure: OwnerAccountsFailure | null
  pausedAccounts?: PausedAccountLookup
}

type Stream = {
  state: OwnerAccountsState | null
  observationRevision: number
  live: boolean
  listeners: Set<() => void>
  close: () => void
}
type CachedOwnerState = { state: OwnerAccountsState; cachedAt: number }

// One accounts stream per host, shared by every reader while mounted; bounded cache prevents empty-bar flashes across focus switches.
const streams = new Map<string, Stream>()
export const observedOwnerPauseChanged = hostWindowEvent('orca:observed-owner-pause-changed')
const lastKnownStates = new Map<string, CachedOwnerState>()

function readCachedState(environmentId: string): OwnerAccountsState | null {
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

function rememberCachedState(environmentId: string, state: OwnerAccountsState): void {
  if (state.failure !== null || state.snapshot === null) {
    lastKnownStates.delete(environmentId)
    return
  }
  lastKnownStates.delete(environmentId)
  lastKnownStates.set(environmentId, {
    state: { snapshot: state.snapshot, failure: null },
    cachedAt: Date.now()
  })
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

export function readObservedOwnerPausedAccounts(
  environmentId: string
): PausedAccountLookup | undefined {
  const stream = streams.get(environmentId)
  return stream?.live ? stream.state?.pausedAccounts : undefined
}

function notifyPauseChange(environmentId: string, previous: PausedAccountLookup | undefined): void {
  if (previous !== readObservedOwnerPausedAccounts(environmentId)) {
    observedOwnerPauseChanged.emit(toRuntimeExecutionHostId(environmentId))
  }
}

function publish(environmentId: string, stream: Stream, state: OwnerAccountsState): void {
  const previous = readObservedOwnerPausedAccounts(environmentId)
  stream.observationRevision += 1
  stream.state = state
  stream.live = state.failure === null && state.snapshot !== null
  rememberCachedState(environmentId, state)
  notifyPauseChange(environmentId, previous)
  stream.listeners.forEach((listener) => listener())
}

function replacePausedAccounts(
  environmentId: string,
  stream: Stream,
  state: OwnerAccountsState,
  pausedAccounts: PausedAccountLookup | undefined
): void {
  stream.state = { ...state, pausedAccounts }
  notifyPauseChange(environmentId, state.pausedAccounts)
  stream.listeners.forEach((listener) => listener())
}

function snapshotState(
  snapshot: ProviderAccountsSnapshot,
  pausedAccounts?: PausedAccountLookup
): OwnerAccountsState {
  // Why: a host that predates published usage answers without it; say so, never spin, and keep its roster.
  return {
    snapshot,
    failure: snapshot.rateLimits ? null : 'usage-not-published',
    ...(pausedAccounts ? { pausedAccounts } : {})
  }
}

function connect(environmentId: string, stream: Stream): void {
  // A shared bot's computer keeps its accounts to its owner, so there is nothing to ask for or retry.
  if (isSharedBotEnvironment(environmentId)) {
    publish(environmentId, stream, { snapshot: null, failure: 'unreachable' })
    return
  }
  let closed = false
  let disconnected = false
  let retry: ReturnType<typeof setTimeout> | undefined
  // Each open makes the host refresh stale usage.
  const reopen = (): void => {
    if (!closed) {
      stop()
      if (stream.state?.pausedAccounts) {
        replacePausedAccounts(environmentId, stream, stream.state, undefined)
      }
      stream.live = false
      connect(environmentId, stream)
    }
  }
  const lost = (): void => {
    if (!closed && !disconnected) {
      disconnected = true
      // Why: losing contact must not erase what the host already vouched for.
      publish(environmentId, stream, {
        snapshot: stream.state?.snapshot ?? null,
        failure: 'unreachable'
      })
      retry = setTimeout(reopen, RECONNECT_DELAY_MS)
    }
  }
  const managedByDesktop = (): void => {
    if (!closed) {
      // Stop polling: this WSL runtime delegates account ownership to its managing desktop.
      stop()
      publish(environmentId, stream, { snapshot: null, failure: 'accounts-managed-by-desktop' })
    }
  }
  const stale = setTimeout(reopen, STALE_REOPEN_MS)
  const watcher = watchProviderAccounts(
    { kind: 'environment', environmentId },
    {
      onSnapshot: (snapshot, pausedAccounts) => {
        // A surviving shared-control handle can replay its ready after a recoverable error.
        if (!closed && (!disconnected || pausedAccounts !== undefined)) {
          if (disconnected) {
            disconnected = false
            clearTimeout(retry)
          }
          const lookup =
            pausedAccounts === undefined
              ? stream.live
                ? stream.state?.pausedAccounts
                : undefined
              : pausedAccounts
                ? indexPausedAccounts(pausedAccounts)
                : undefined
          publish(environmentId, stream, snapshotState(snapshot, lookup))
        }
      },
      onSwitching: (pausedAccounts) => {
        if (!closed && !disconnected && stream.live && stream.state?.snapshot) {
          replacePausedAccounts(
            environmentId,
            stream,
            stream.state,
            pausedAccounts ? indexPausedAccounts(pausedAccounts) : undefined
          )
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
    }
  )
  const stop = (): void => {
    closed = true
    clearTimeout(stale)
    clearTimeout(retry)
    watcher.close()
  }
  stream.close = stop
}

export function subscribeOwnerAccounts(environmentId: string, listener: () => void): () => void {
  let stream = streams.get(environmentId)
  if (!stream) {
    stream = {
      state: readCachedState(environmentId),
      observationRevision: 0,
      live: false,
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
      const previous = readObservedOwnerPausedAccounts(environmentId)
      streams.delete(environmentId)
      current.state = null
      current.live = false
      current.close()
      notifyPauseChange(environmentId, previous)
    }
  }
}

export function readOwnerAccounts(environmentId: string): OwnerAccountsState | null {
  return streams.get(environmentId)?.state ?? readCachedState(environmentId)
}

/** Each connection installs a new close function. Pause changes leave the observation current. */
export type OwnerAccountsStreamToken = Pick<Stream, 'close' | 'observationRevision'>

export function currentOwnerAccountsStream(environmentId: string): OwnerAccountsStreamToken | null {
  const stream = streams.get(environmentId)
  return stream ? { close: stream.close, observationRevision: stream.observationRevision } : null
}

/** Follow-up work must use the latest live observation from the connection that started the read. */
export function currentOwnerRefreshSnapshot(
  environmentId: string,
  startedOn: OwnerAccountsStreamToken | null
): ProviderAccountsSnapshot | null {
  const stream = streams.get(environmentId)
  return stream?.live && stream.close === startedOn?.close ? (stream.state?.snapshot ?? null) : null
}

/**
 * A direct read of the host (forced refresh) lands where every reader sees it.
 * Why the token: once that stream closed (e.g. A→B→A), the read belongs to an earlier observation.
 */
export function applyOwnerAccountsSnapshot(
  environmentId: string,
  snapshot: ProviderAccountsSnapshot,
  startedOn: OwnerAccountsStreamToken | null
): void {
  const stream = streams.get(environmentId)
  if (
    stream &&
    startedOn &&
    stream.close === startedOn.close &&
    stream.observationRevision === startedOn.observationRevision
  ) {
    publish(
      environmentId,
      stream,
      snapshotState(snapshot, stream.live ? stream.state?.pausedAccounts : undefined)
    )
  }
}
