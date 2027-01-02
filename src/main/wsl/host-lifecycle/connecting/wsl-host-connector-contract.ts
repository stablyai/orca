/** What the WSL host service drives (the distro holder, server connections and liveness, or an e2e fake), and its dependencies. */
import type { WslStoppedDistroRecheck } from './wsl-stopped-distro-recheck'
import type {
  WslHostServerStop,
  WslHostStatus
} from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslHostDistroCandidate } from '../wsl-host-distro-list'
import type { WslRunningDistrosRead } from '../../discovery/wsl-background-distro-gate'
import type { WslOrcadConnection } from '../../orcad/connection/wsl-orcad-connection-types'
import type {
  WslOrcadConnectIntent,
  WslOrcadConnectionStatus
} from '../../orcad/connection/wsl-orcad-connection-status'

/** `stopped` and `unreachable` rest on a confirmed running list; `unavailable` could not read it. */
export type WslHostReachability = 'available' | 'unreachable' | 'stopped' | 'unavailable'

/** The WSL side the service drives: distro holder, server connections, liveness (or an e2e fake). */
export type WslHostConnector = {
  listDistros(): Promise<WslHostDistroCandidate[]>
  /**
   * User-initiated Add only: boots a stopped distro under the holder's boot deadline and holds it,
   * so the Add's in-distro reads run warm. Undone by releaseHolder.
   */
  startForAdd(distro: string): Promise<void>
  /** Runs in the distro, so it boots a stopped one: only after the user chose to. */
  readOrcadPublicKey(distro: string, noBoot?: boolean): Promise<string | null>
  /** User-initiated; may boot the distro. An intent retries or forces a skipped update. */
  connect(distro: string, options?: WslOrcadConnectIntent): Promise<WslOrcadConnection>
  /** Explicit retry must clear pairing-repair failures and spent caps. */
  forgetPairingFailures?(environmentId: string): void
  /** The user opened work on the host, or its distro was seen stopped: background work may launch again. */
  forgetLaunchRefusal?(distro: string): void
  get(distro: string): WslOrcadConnection | null
  /** Checks the paired server without starting a stopped or unconfirmed distro. */
  isReachable(distro: string, environmentId: string): Promise<boolean>
  /** The same check, telling a confirmed-stopped distro from an unconfirmed one. */
  reachability(distro: string, environmentId: string): Promise<WslHostReachability>
  /** A connect, Update or Force runs for the distro, perhaps before any status shows it. */
  isConnecting(distro: string): boolean
  /** Liveness is deciding whether the distro stopped; its running list may be stale. */
  isSettling(distro: string): boolean
  disconnect(distro: string): Promise<void>
  /** Ends the host's terminals, orcad and its terminal daemon; never boots a stopped distro. A kept
   *  chat refuses it before anything ends; `toRestart` refuses an unanswered count there too. */
  stopServer(
    distro: string,
    environmentId: string,
    options?: { toRestart: boolean }
  ): Promise<WslHostServerStop>
  /** The current name by GUID (a rename) or name; false when gone, null when unreadable. Never boots. */
  resolveDistroName(distro: string, distroId?: string): Promise<string | false | null>
  releaseHolder(distro: string): Promise<void>
  /** Startup: keeps the holders an earlier run left and releases those `isWanted` refuses. */
  adoptHolders(isWanted: (distro: string) => boolean | Promise<boolean>): Promise<void>
  dispose(): Promise<void>
}

export type WslHostServiceDependencies = {
  userDataPath: () => string
  isEnabled: () => boolean
  /** Whether this build ships the orcad template a WSL host deploys from. */
  hasServerFiles: () => boolean
  publish: (status: WslHostStatus) => void
  /** Every connection change, for an Add dialog whose distro has no host status yet. */
  publishAddProgress?: (distro: string, status: WslOrcadConnectionStatus) => void
  /** The environment's pairing changed: transports that authenticate with the old one retire. */
  pairingChanged: (environmentId: string) => void
  /** A connection came up: verify the server now rather than on the status owner's backoff. */
  ready: (environmentId: string, distro: string) => void
  removed: (environmentId: string) => Promise<void> | void
  /** Test seam; production runs the task once a running list confirms the distro runs again. */
  deferUntilRunning?: (distro: string, key: string, task: () => unknown) => (() => void) | void
  /** Test seam for the launch connect's one running-list read (#49559); never boots a distro. */
  readRunningDistros?: () => Promise<WslRunningDistrosRead>
  /** Test seam: the distro's registration GUID (reg.exe, not wsl.exe); null when unreadable. */
  readDistroId?: (distro: string) => Promise<string | null>
  /** Test seam: the throttled fresh running-list read a user's call takes after a cached stop. */
  recheckStoppedDistros?: WslStoppedDistroRecheck
}
