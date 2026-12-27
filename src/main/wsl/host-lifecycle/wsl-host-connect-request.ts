import { readOrcadUpdateConsent } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type {
  WslHostConnectIntent,
  WslHostPastLiveTerminals
} from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

export type WslHostConnectRequest = {
  intent?: WslHostConnectIntent
  /** Update past live terminals, pinned to the build the user saw deferred. */
  pastLiveTerminals?: WslHostPastLiveTerminals
  withdrawPendingRemoval?: boolean
  /** Move to a replaced distro's host: connects a running distro only; never boots one (main-process callers). */
  noBoot?: boolean
  /** Orca's own automatic step, not the user's act: never launches past a held lasting refusal. */
  background?: boolean
  /** An unfinished move waits for this connect: any failure brings the projects back online. */
  onlyWayBack?: boolean
  /**
   * The user's own click (the host row's Connect, Move to host): only it may pair with the server
   * of a distro the registry shows replaced. Every other connect keeps the pinned check.
   */
  acceptReplacedDistro?: boolean
  /** The user's own click only: set the last server's leftover files aside once it is proven gone. */
  setAsideLeftovers?: boolean
}

/** What a renderer's `wslHosts:connect` asks of the service. */
export function wslHostConnectOptions(request: {
  intent?: unknown
  pastLiveTerminals?: unknown
  withdrawPendingRemoval?: unknown
  acceptReplacedDistro?: unknown
  setAsideLeftovers?: unknown
}): WslHostConnectRequest & { withdrawPendingRemoval: boolean } {
  const pastLive = readOrcadUpdateConsent(request.pastLiveTerminals)
  return {
    ...(request.acceptReplacedDistro === true ? { acceptReplacedDistro: true } : {}),
    ...(request.setAsideLeftovers === true ? { setAsideLeftovers: true } : {}),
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
