import type {
  WslHostConnectIntent,
  WslHostPastLiveTerminals
} from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

export type WslHostConnectRequest = {
  intent?: WslHostConnectIntent
  /** Update past live terminals, pinned to the build the user saw deferred. */
  pastLiveTerminals?: WslHostPastLiveTerminals
  withdrawPendingRemoval?: boolean
  /** R38's Move to host: connects a running distro only; never boots one (main-process callers). */
  noBoot?: boolean
}

/** What a renderer's `wslHosts:connect` asks of the service. */
export function wslHostConnectOptions(request: {
  intent?: unknown
  pastLiveTerminals?: unknown
  withdrawPendingRemoval?: unknown
}): WslHostConnectRequest & { withdrawPendingRemoval: boolean } {
  const pastLive = readPastLiveTerminals(request.pastLiveTerminals)
  return {
    // The Settings Connect is the user's own: it keeps a host whose Remove didn't finish. A caller
    // passing false gets the "removal pending" refusal instead.
    withdrawPendingRemoval: request.withdrawPendingRemoval !== false,
    // Passing live terminals rides on Update's admission; only the pinned build may be passed.
    ...(pastLive
      ? { intent: 'update' as const, pastLiveTerminals: pastLive }
      : request.intent === 'update' ||
          request.intent === 'force' ||
          request.intent === 'restart-as-wsl-host'
        ? { intent: request.intent }
        : {})
  }
}

function readPastLiveTerminals(value: unknown): WslHostPastLiveTerminals | null {
  if (typeof value !== 'object' || value === null || !('incumbentVersion' in value)) {
    return null
  }
  const { incumbentVersion } = value
  const uncounted = 'uncounted' in value && value.uncounted === true
  return typeof incumbentVersion === 'string' || incumbentVersion === null
    ? { incumbentVersion, ...(uncounted ? { uncounted: true as const } : {}) }
    : null
}
