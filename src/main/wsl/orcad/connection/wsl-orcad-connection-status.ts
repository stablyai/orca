import type { OrcadTerminalCensus } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type {
  WslHostAddStage,
  WslHostUpdateIntent,
  WslHostDeferredUpdate,
  WslHostPastLiveTerminals
} from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslHostCopyParams } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslLivenessUnverifiableReason } from '../liveness/wsl-orcad-liveness-verdict'
import type { RuntimeDownload } from '../../../node-runtime/pinned-runtime-materializer'
import type { InstallLockWait } from '../../../managed-server/install/install-lock/remote-install-lock'

/** The WSL host service publishes terminal verdicts proven by the distro; null leaves ownership to orcad, whose reconnect census reports surviving daemon sessions. */
export type WslOrcadConnectionStatus =
  | {
      state: 'connecting'
      /** Another install holds this server version's install lock. */
      installLockWait?: InstallLockWait
      nodeDownload?: RuntimeDownload
      /** The step a connect publishing "Connecting" is on (no prior status, no bridge yet); main
       *  forwards it as add progress only for a distro that is not a host yet. */
      addStage?: WslHostAddStage
    }
  | { state: 'ready'; census: OrcadTerminalCensus | null }
  | {
      state: 'reconnecting'
      reason: 'orcad-exited' | 'distro-restarted' | 'distro-stopped' | 'census'
      attempt: number
      /** Until the next try; null while one runs. */
      retryInMs: number | null
      terminals: 'exited' | 'unverifiable'
    }
  | {
      state: 'distro-stopped'
      terminals: 'exited'
      /** False: nothing user-visible needs it, so it is not booted; it reconnects once running. */
      recovering: boolean
    }
  | {
      state: 'unverifiable'
      reason: WslLivenessUnverifiableReason
      terminals: 'unverifiable'
    }
  /** orcad stopped (crash or managed idle exit) with nothing user-visible on it; not relaunched. */
  | { state: 'idle'; terminals: 'unverifiable' }
  | {
      state: 'failed'
      reason: string
      /** `reason`'s WSL_HOST_STATUS_DETAIL_COPY code; absent for verbatim connect errors. */
      reasonCode?: string
      reasonParams?: WslHostCopyParams
      terminals: 'exited' | 'unverifiable'
      /** Offer "Set aside old server files…". */
      leftoverServerFiles?: true
      /** A connect the host deferred: what Update or Force would retry, since nothing serves. */
      deferredUpdate?: WslHostDeferredUpdate
    }
  | { state: 'closed' }

type WslConnectingProgress = Pick<
  Extract<WslOrcadConnectionStatus, { state: 'connecting' }>,
  'installLockWait' | 'nodeDownload' | 'addStage'
>

/** An Add's lock waits, Node download and steps, each published with the others' latest. */
export function wslAddProgressReporter(publish: (status: WslOrcadConnectionStatus) => void): {
  onInstallLockWait: (wait: InstallLockWait | null) => void
  onNodeDownload: (download: RuntimeDownload | null) => void
  onStage: (stage: WslHostAddStage) => void
} {
  let progress: WslConnectingProgress = {}
  const report = (next: WslConnectingProgress): void => {
    progress = next
    publish({ state: 'connecting', ...progress })
  }
  return {
    onInstallLockWait: (wait) => {
      const { installLockWait: _ended, ...rest } = progress
      report(wait ? { ...rest, installLockWait: wait } : rest)
    },
    onNodeDownload: (download) => {
      const { nodeDownload: ended, ...rest } = progress
      // A cached archive ends a download that never started.
      if (download || ended) {
        report(download ? { ...rest, nodeDownload: download } : rest)
      }
    },
    onStage: (addStage) => {
      const { nodeDownload: _ended, ...rest } = progress
      report({ ...rest, addStage })
    }
  }
}

/** What a user-initiated connect asks of the host's update. */
export type WslOrcadConnectIntent = {
  intent?: WslHostUpdateIntent
  /** Update past live terminals, pinned to the build the user saw deferred. */
  pastLiveTerminals?: WslHostPastLiveTerminals
  /** The user's "Set aside and connect": the launch may move the last server's files aside. */
  setAsideLeftovers?: boolean
  /** Only reconnect a distro confirmed running; a runtime call must never boot one. */
  noBoot?: boolean
  /** A poll or runtime call, not the user's act: never launches past a held lasting refusal. */
  background?: boolean
  /** The user clicked this set-up: it may start the distro once, never again after a stop. */
  endOnStop?: boolean
  /** The caller tries again after such a failure, so the row stays on "Connecting" until then. */
  triedAgainAfter?: (error: unknown) => boolean
  /** #49559: the launch connect never installs a server the distro lacks. */
  requireInstalled?: boolean
  /** How a no-boot connect confirms the distro runs (set by the connector). */
  requireRunning?: (distro: string) => Promise<boolean>
  /** Ends the connect's deploy and its wsl.exe calls (a migration trial's cap). */
  signal?: AbortSignal
  /** The distro was replaced (new registry GUID); pair with its new server as an Add does. */
  freshPairing?: boolean
  /** Refuse unless the server's identity is verified (an unanswered check is not enough). */
  requireVerifiedIdentity?: boolean
}

/** Retain failed-connect deferrals so Update/Force remains available when nothing serves. */
export function wslConnectFailedStatus(
  reason: string,
  deferral: WslHostDeferredUpdate | null
): Extract<WslOrcadConnectionStatus, { state: 'failed' }> {
  if (!deferral) {
    return { state: 'failed', reason, terminals: 'unverifiable' }
  }
  // Keep every row hint (incumbent pin, counted chats, stopped server); dropping them re-defers Update (#52171).
  const { candidateVersion, code, reason: why, forceable } = deferral
  const { incumbentVersion, countedNoChats, incumbentStopped } = deferral
  const deferredUpdate: WslHostDeferredUpdate = {
    candidateVersion,
    code,
    reason: why,
    forceable,
    ...(deferral.firstBlockingChatTitle
      ? { firstBlockingChatTitle: deferral.firstBlockingChatTitle }
      : {}),
    ...(incumbentVersion !== undefined ? { incumbentVersion } : {}),
    ...(countedNoChats ? { countedNoChats } : {}),
    ...(incumbentStopped ? { incumbentStopped } : {})
  }
  return { state: 'failed', reason, terminals: 'unverifiable', deferredUpdate }
}
