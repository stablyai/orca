import type { WslConnectStepReporter } from './connection/wsl-orcad-connect-step-times'
import type { RuntimeDownload } from '../../node-runtime/pinned-runtime-materializer'
import type { PairingOffer } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type {
  WslHostAddStage,
  WslHostDeferredUpdate,
  WslHostPastLiveTerminals
} from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { InstallLockWait } from '../../managed-server/install/install-lock/remote-install-lock'
import type { OrcadUpdateIntent } from '../../managed-server/lifecycle/updates/orcad-managed-update-decision'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import type { readWslOrcadIncumbent } from './wsl-orcad-incumbent'
import type { OrcadLaunchBlockedError } from '../../managed-server/activation/orcad-launch-blocked'

export type WslOrcadLaunch =
  | {
      outcome: 'ready'
      distro: string
      /** The Lxss registration GUID for the deployment record's `distroId`; null if unreadable. */
      distroId: string | null
      /** The Linux account orcad runs as, which the host's record pins; null if unreadable. */
      linuxUser: string | null
      /** The distro's default account when it isn't `linuxUser`, for the host's "runs as" note. */
      defaultLinuxUser: string | null
      /** The loopback port orcad bound inside the distro (another one when the preferred was taken). */
      port: number
      fullVersion: string
      pid: number | null
      readiness: ServeReadiness
      holder: 'adopted' | 'spawned' | 'unverifiable'
      /** The pinned account's readable key differed from the paired one before launch. */
      pairedKeyChanged?: true
      /** An orcad the record did not name (e.g. left by a failed Remove), now recorded. */
      adoptedInstance?: { version: string; pid: number }
      /** Set when `fullVersion` is the incumbent because the update must wait. */
      deferredUpdate?: WslHostDeferredUpdate
    }
  | ({
      outcome: 'deferred'
      distro: string
      /** The slot guard refused to start the new server or the incumbent; the deferral follows from that. */
      launchBlocked?: OrcadLaunchBlockedError
      /** `reason` quotes this error. */
      quotedError?: Error
    } & WslHostDeferredUpdate)

export type WslOrcadDeployOptions = {
  /** The WSL environment's id; keys host-scoped state (wake dedupe). Defaults per distro. */
  environmentId?: string
  label?: string
  /** Defaults to a connect. */
  intent?: OrcadUpdateIntent
  /** With intent `update`: pass live terminals (or a confirmed uncounted census), only over this build. */
  pastLiveTerminals?: WslHostPastLiveTerminals
  /** The user asked to set the last server's leftover files aside once it is proven gone. */
  setAsideLeftovers?: boolean
  signal?: AbortSignal
  /** Defaults to one created over `userData`; the app should pass its shared instance. */
  holder?: WslDistroHolder
  createTransport?: (target: WslOrcadHostTarget) => OrcadHostTransport & { dispose?(): void }
  readRegistryId?: (distro: string) => Promise<string | null>
  /** The registry id the host was paired under; null when the user's Connect accepts another. */
  recordedDistroId?: string | null
  readIncumbent?: typeof readWslOrcadIncumbent
  /** This desktop's enrolled pairing, which the incumbent's terminal count authenticates with. */
  pairedOffer?: PairingOffer | null
  /** The orcad template to deploy from; defaults to the packaged one. */
  templateDir?: string
  /** Refuse (quietly) rather than install a server the distro lacks: the launch connect. */
  requireInstalled?: boolean
  /** A no-boot connect's running check, re-read before any further wake. */
  requireRunning?: () => Promise<boolean>
  onInstallLockWait?: (wait: InstallLockWait | null) => void
  onNodeDownload?: (download: RuntimeDownload | null) => void
  /** Each step of the launch as it starts, for an Add's progress. */
  onStage?: (stage: WslHostAddStage) => void
  /** Each step as it starts, for the connect's trace line. */
  onStep?: WslConnectStepReporter
}

/** What a bridge connect passes straight through to its deploy. */
export type WslOrcadConnectDeployOptions = Pick<
  WslOrcadDeployOptions,
  'pastLiveTerminals' | 'requireInstalled' | 'setAsideLeftovers'
>
