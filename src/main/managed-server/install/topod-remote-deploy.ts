/** Activate under a durable host fence/journal only after candidate readiness. Recover the incumbent only with safe profile state; retain changed state/snapshot for explicit recovery. */
import { logTopodActivationOutcome } from '../activation/topod-activation-outcome-log'
import { join } from 'node:path'
import type { TopodHostTransport } from './topod-host-transport'
import type { TopodUpdateForce } from '../activation/topod-update-plan'
import { TOPOD_INSTALL_MODEL } from './remote-install-model'
import { computeRemoteInstallDir, readLocalFullVersion } from './remote-versioned-install'
import { readTopodActivationRecord } from '../activation/topod-activation-record-store'
import type { TopodActivationRecord } from '../activation/topod-activation-record'
import type { TopodActivationVerdict } from '../activation/topod-activation-gate'
import type { TopodTerminalCensus } from '../../../shared/remote-runtime/topod-lifecycle/topod-terminal-census'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { installTopodBundle } from './topod-remote-install'
import type { InstallLockWait } from './remote-install-lock'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { TOPOD_STARTUP_READINESS_TIMEOUT_MS } from '../../../shared/remote-runtime/topod-distribution/topod-profile-preflight'
import { materializeTopodArtifact } from '../../topod/artifact-slots/topod-artifact-materializer'
import { readTopodBundleTarget } from './topod-deployment-target'
import { resolveTopodRuntimeTarget } from '../lifecycle/topod-runtime-target'
import {
  topodNodeRuntimeInstallOptions,
  type NodeRuntimeDownloadBudget
} from './topod-node-runtime-install-options'
import {
  topodActivationFenceExists,
  resolveTopodActivationReadinessTimeout,
  withTopodActivationLock
} from '../activation/topod-activation-lock'
import { activateInstalledTopod } from '../activation/topod-installed-activation'
import { topodActivationFenceRefusal } from '../activation/topod-activation-fence-hold'

export type TopodDeployOptions = {
  conn: TopodHostTransport
  host: RemoteHostPlatform
  remoteHome: string
  /** An already assembled bundle; otherwise materialize the packaged template for this host. */
  localTopodDir?: string
  /** The bundle's runtime target; read from `localTopodDir` or probed when absent. */
  target?: NodeRuntimeTarget
  /** Where the pinned runtime archive is cached; defaults beside the topod artifact cache. */
  runtimeCacheRoot?: string
  nodePath: string
  userDataDir: string
  bindHost: string
  port: number
  /** Caller supplies a protocol-aware census; unanswered host evidence must never become zero live terminals. */
  census: TopodTerminalCensus
  /** Bind census to its incumbent record; a changed locked record makes earlier counts unverifiable. */
  censusRecord?: TopodActivationRecord
  /** WSL only: the record and fence this connect read moments ago; skips the same pre-upload reads. */
  preRead?: { record: TopodActivationRecord; fenceOpen: boolean }
  /** WSL only: a same-version deploy skips its fence; the caller's wake re-checks under its own. */
  sameVersionFencedByCaller?: boolean
  /** Recount under fence just before stopping the same incumbent; uploads may outdate initial counts and failures stay unverifiable. */
  recountCensus: () => Promise<TopodTerminalCensus>
  /** Best-effort reopen when incumbent keeps serving; admission also expires server-side. */
  releaseIncumbentAdmission: () => Promise<void>
  force?: TopodUpdateForce
  /** The Topo app version activating, recorded so an older client never downgrades the host. */
  appVersion?: string
  /** Reapply version policy under lock because peer activation/stop may land during upload. */
  admitRecord?: (record: TopodActivationRecord, candidateVersion: string) => string | null
  readinessTimeoutMs?: number
  /** WSL only; SSH hosts always re-hash the runtime (see `installTopodBundle`). */
  recordedNodeRuntimeProbe?: boolean
  /** WSL only: bounded Node runtime downloads; SSH keeps the default timing. */
  nodeRuntimeDownload?: NodeRuntimeDownloadBudget
  /** WSL only: the host is a distro on this machine (see `installTopodBundle`). */
  localWslHost?: boolean
  /** Another install holds this version's lock; lets the UI say what the connect waits for. */
  onInstallLockWait?: (wait: InstallLockWait | null) => void
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  signal?: AbortSignal
}

export type TopodDeployResult =
  | { outcome: 'installed-and-activated'; fullVersion: string; verdict: TopodActivationVerdict }
  | { outcome: 'already-active'; fullVersion: string }
  | {
      outcome: 'installed-not-activated'
      fullVersion: string
      code: string
      reason: string
      /** The candidate's own preflight or launch check failed; a deferral never sets this. */
      startCheckFailed?: true
      /** This deploy uploaded the slot rather than finding it already installed. */
      freshlyInstalled?: true
      /** Full force may pass this uncounted-census deferral once the candidate proves no daemon. */
      forceable?: true
      liveTerminals?: number
    }

export async function deployTopod(
  input: TopodDeployOptions,
  retryClearedFence = true
): Promise<TopodDeployResult> {
  const target =
    input.target ??
    (input.localTopodDir
      ? readTopodBundleTarget(input.localTopodDir)
      : await resolveTopodRuntimeTarget(input))
  const runtimeCacheRoot =
    input.runtimeCacheRoot ?? join(getAppEnvironment().getPath('userData'), 'topod-artifacts')
  const options = {
    ...input,
    target,
    readinessTimeoutMs: resolveTopodActivationReadinessTimeout(
      input.readinessTimeoutMs,
      TOPOD_STARTUP_READINESS_TIMEOUT_MS
    ),
    ...topodNodeRuntimeInstallOptions(target, runtimeCacheRoot, input),
    localTopodDir:
      input.localTopodDir ?? (await materializeTopodArtifact(target, { signal: input.signal }))
  }
  const fullVersion = readLocalFullVersion(options.localTopodDir)
  const remoteDir = computeRemoteInstallDir(TOPOD_INSTALL_MODEL, options.remoteHome, fullVersion)
  const held = async (): Promise<TopodDeployResult> => {
    const { cleared, ...refusal } = await topodActivationFenceRefusal(options, 'update')
    // Retry one cleared abandoned fence; repeated abandonment must surface to the caller.
    if (cleared && retryClearedFence) {
      return deployTopod(
        {
          ...input,
          preRead: undefined,
          sameVersionFencedByCaller: undefined,
          target,
          localTopodDir: options.localTopodDir
        },
        false
      )
    }
    return { outcome: 'installed-not-activated', fullVersion, ...refusal }
  }
  // Refuse before upload, then re-read both admission inputs under fence.
  const preUploadRecord = options.preRead?.record ?? (await readTopodActivationRecord(options))
  const censusRecord = options.censusRecord ?? preUploadRecord
  // An unanswered probe only skips this shortcut; lock acquisition still arbitrates.
  if (
    !options.preRead?.fenceOpen &&
    (await topodActivationFenceExists(options).catch(() => false))
  ) {
    return held()
  }

  const installed = await installTopodBundle(options, fullVersion, remoteDir)
  if (options.sameVersionFencedByCaller && preUploadRecord.active === fullVersion) {
    return { outcome: 'already-active', fullVersion }
  }

  const result = await logTopodActivationOutcome(
    `update to ${fullVersion}`,
    () =>
      withTopodActivationLock(
        options,
        (lock) =>
          activateInstalledTopod({ ...options, censusRecord }, fullVersion, remoteDir, lock),
        held
      ),
    ['installed-and-activated', 'already-active']
  )
  return installed === 'uploaded' && result.outcome === 'installed-not-activated'
    ? { ...result, freshlyInstalled: true }
    : result
}
