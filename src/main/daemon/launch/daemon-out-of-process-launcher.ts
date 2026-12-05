import { randomUUID } from 'node:crypto'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import type { DaemonReplaceReason } from '../../../shared/telemetry/daemon-lifecycle-telemetry'
import { DaemonClient } from '../transport/client/daemon-client'
import {
  DaemonEndpointOwnershipError,
  holdDaemonAdoptionLease,
  reconcileDaemonPidOwnership
} from './daemon-endpoint-adoption'
import { LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS } from '../../startup/pty-startup/first-window-startup-services'
import {
  DAEMON_CHILD_STARTUP_TIMEOUT_MS,
  DaemonEndpointUnavailableError,
  launchDaemonChild,
  terminateLaunchedDaemonChild
} from './daemon-launched-child'
import { getDaemonEntryPath, probeDaemonSocket as probeSocket } from './daemon-launch-paths'
import { materializeRelocatedDaemonHost } from '../executable-host/windows/daemon-host-relocation'
import { pruneDaemonHostStaging } from '../executable-host/windows/daemon-host-prune'
import {
  appImageDaemonIdentityPath,
  resolveAppImageDaemonLaunch
} from '../executable-host/linux/daemon-appimage-launch'
import { resolveAppImageGenerationDaemonLaunch } from '../executable-host/linux/daemon-appimage-generation-launch'
import { waitForAppImageCopyPreExtraction } from '../../cli/appimage/appimage-copy-pre-extraction'
import { launchMacDaemonFromStableBundle } from '../executable-host/macos/macos-daemon-launchd'
import { DAEMON_RECOVERY_BUDGET_MS, daemonRecoveryProbeTimeoutMs } from './daemon-recovery-budget'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import {
  getDaemonPidPath,
  type DaemonLauncher,
  type DaemonProcessHandle,
  unlinkOwnedDaemonPidFile
} from './daemon-spawner'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { type DaemonLaunchPolicy, prepareDaemonReplacement } from './daemon-replacement-preflight'
export type { DaemonLaunchPolicy }
import { createSameProtocolHandoverAttempt } from './daemon-live-handover'
import { resolveDaemonFdClosingExec } from './daemon-fd-closing-exec'
import { ensureDaemonSocketDir } from '../endpoint/publication/daemon-socket-endpoint-path'
import { inspectDaemonHostImage } from '../executable-host/linux/daemon-host-image'
import { noteSeveredDaemon } from '../providers/lifecycle/daemon-host-image-state'
import { readDaemonPidRecord } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'

// Carry the adapter's cause into launch reporting even if the outgoing daemon self-retires first.
let attributedReplaceReason: DaemonReplaceReason | null = null

// The fork fallback's readiness wait plus the lease and adapter connects must still fit the gate.
const MAC_STABLE_LAUNCH_HANDOFF_MS =
  LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS - DAEMON_CHILD_STARTUP_TIMEOUT_MS - 5_000

export function attributeNextDaemonReplacement(reason: DaemonReplaceReason): void {
  attributedReplaceReason = reason
}

// Check every adoption: severed AppImage daemons can answer RPCs but must not receive new terminals.
function createPreservedDaemonHandle(
  runtimeDir: string,
  pidPath: string,
  options?: {
    mode?: 'degraded-new-pty-fallback'
    adopted?: boolean
    shutdown?: () => Promise<void>
  }
): DaemonProcessHandle {
  const handle: DaemonProcessHandle = {
    ...(options?.adopted === false ? {} : { adopted: true }),
    shutdown:
      options?.shutdown ??
      (async () => {
        await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION)
      })
  }
  const hostImage = inspectDaemonHostImage(readDaemonPidRecord(pidPath))
  if (hostImage.verdict === 'severed') {
    console.warn(
      `[daemon] DEGRADED MODE: keeping daemon PID ${hostImage.pid} whose AppImage files are gone. Existing sessions keep working; fresh terminals run on the local provider WITHOUT daemon persistence until you restart the terminal daemon.`
    )
    noteSeveredDaemon(hostImage)
    handle.mode = 'degraded-new-pty-fallback'
    handle.quarantine = 'host-image-severed'
    return handle
  }
  if (options?.mode) {
    handle.mode = options.mode
  }
  return handle
}

export function createOutOfProcessLauncher(
  runtimeDir: string,
  policy: DaemonLaunchPolicy = {}
): DaemonLauncher {
  const { macosLoginSessionWatch = false, startupTimeoutMs, spawnAdmission } = policy
  return async (socketPath, tokenPath, suppliedPidPath, suppliedLaunchNonce) => {
    const entryPath = getDaemonEntryPath(policy.entryFileName)
    // Adoption and preflight share one absolute recovery budget.
    const launchStartedAtMs = Date.now()
    const recoveryDeadlineMs = launchStartedAtMs + DAEMON_RECOVERY_BUDGET_MS
    const pidPath = suppliedPidPath ?? getDaemonPidPath(runtimeDir)
    const launchNonce = suppliedLaunchNonce ?? randomUUID()
    // Consume before any await; the respawn closure must write this slot without yielding to another launch.
    const attributedReason = attributedReplaceReason
    attributedReplaceReason = null
    // Prove endpoint directories private and ours before adoption or health probes.
    ensureDaemonSocketDir(socketPath)
    let adoptionClient: DaemonClient | null = new DaemonClient({ socketPath, tokenPath })
    try {
      await adoptionClient.ensureConnectedWithin(daemonRecoveryProbeTimeoutMs(recoveryDeadlineMs))
      await reconcileDaemonPidOwnership(adoptionClient, pidPath)
    } catch {
      adoptionClient.disconnect()
      adoptionClient = null
    }
    const releaseAdoptionClient = (): void => {
      adoptionClient?.disconnect()
      adoptionClient = null
    }
    const leaseHandle = (
      handle: DaemonProcessHandle,
      extra?: { connectedClient?: DaemonClient; expectedIdentity?: DaemonEndpointIdentity }
    ): Promise<DaemonProcessHandle> =>
      holdDaemonAdoptionLease(handle, { socketPath, tokenPath, pidPath, ...extra })

    const preserveDaemon = async (
      mode?: 'degraded-new-pty-fallback',
      overrides?: { adopted?: boolean; shutdown?: () => Promise<void> }
    ): Promise<DaemonProcessHandle> => {
      const connectedClient = adoptionClient ?? undefined
      adoptionClient = null
      return leaseHandle(createPreservedDaemonHandle(runtimeDir, pidPath, { mode, ...overrides }), {
        connectedClient
      })
    }
    try {
      const environment = getAppEnvironment()
      const appImage = resolveAppImageDaemonLaunch({
        entryPath,
        appPath: environment.getAppPath(),
        appVersion: environment.getVersion()
      })
      const resolveGeneration = (): ReturnType<typeof resolveAppImageGenerationDaemonLaunch> =>
        resolveAppImageGenerationDaemonLaunch({ entryPath, appVersion: environment.getVersion() })
      let generation = resolveGeneration()
      const extractedGeneration = generation && 'launch' in generation ? generation.launch : null
      const launchParams = {
        entryPath,
        userDataPath: environment.getPath('userData'),
        socketPath,
        tokenPath,
        pidPath,
        launchNonce,
        macosLoginSessionWatch,
        startupTimeoutMs,
        spawnAdmission
      }
      const spawnDaemonProcess = async (
        overrides: Partial<typeof launchParams> & {
          macLabelSuffix?: string
          macDeadlineMs: number
          gen: typeof extractedGeneration
          pruneStaging?: boolean
        }
      ) => {
        const targetParams = { ...launchParams, ...overrides }
        const macHandle = await launchMacDaemonFromStableBundle(
          {
            ...targetParams,
            runtimeDir,
            macLaunchdLabelSuffix: overrides.macLabelSuffix,
            entryFileName: policy.entryFileName
          },
          overrides.macDeadlineMs
        )
        if (macHandle) {
          return { kind: 'mac' as const, handle: macHandle }
        }
        const relocatedHost = await materializeRelocatedDaemonHost()
        if (overrides.pruneStaging) {
          void pruneDaemonHostStaging()
        }
        const launched = await launchDaemonChild({
          ...targetParams,
          forkEntryPath: relocatedHost ? relocatedHost.entryPath : entryPath,
          relocatedExecPath: relocatedHost?.execPath,
          appImage: relocatedHost ? undefined : (appImage ?? undefined),
          extractedGeneration: overrides.gen ?? undefined,
          fdClosingExec: await resolveDaemonFdClosingExec()
        })
        return { kind: 'child' as const, launched }
      }
      const tryLiveHandover =
        policy.entryFileName === 'daemon-relay-entry.js'
          ? undefined
          : createSameProtocolHandoverAttempt({
              runtimeDir,
              socketPath,
              tokenPath,
              pidPath,
              leaseHandle,
              launchStaged: async (stagingSocket, stagingToken) => {
                const staged = await spawnDaemonProcess({
                  socketPath: stagingSocket,
                  tokenPath: stagingToken,
                  pidPath: '',
                  launchNonce: randomUUID(),
                  macLabelSuffix: `${policy.macLaunchdLabelSuffix ?? 'primary'}-ho`,
                  macDeadlineMs: Date.now() + 10_000,
                  gen: extractedGeneration
                })
                return staged.kind === 'mac'
                  ? staged.handle
                  : { shutdown: () => terminateLaunchedDaemonChild(staged.launched.child) }
              }
            })
      const preservedHandle = await prepareDaemonReplacement({
        runtimeDir,
        socketPath,
        tokenPath,
        entryPath:
          extractedGeneration?.identityPath ??
          (appImage ? appImageDaemonIdentityPath(appImage) : entryPath),
        recoveryDeadlineMs,
        attributedReason,
        adoptedIdentity: adoptionClient?.getDaemonIdentity(),
        releaseAdoptionClient,
        preserveDaemon,
        tryLiveHandover,
        launchNonce
      })
      if (preservedHandle) {
        return preservedHandle
      }

      if (
        generation &&
        'fallback' in generation &&
        generation.fallback === 'no-extracted-copy' &&
        (await waitForAppImageCopyPreExtraction())
      ) {
        generation = resolveGeneration()
      }
      const launchGeneration = generation && 'launch' in generation ? generation.launch : null
      if (generation && 'fallback' in generation) {
        console.warn(
          `[daemon] AppImage daemon host fallback reason=${generation.fallback}: starting it on Electron, ${appImage ? 'from its own mount' : 'from the current mount'}`
        )
      }
      let launched
      try {
        const spawned = await spawnDaemonProcess({
          macLabelSuffix: policy.macLaunchdLabelSuffix,
          macDeadlineMs: launchStartedAtMs + MAC_STABLE_LAUNCH_HANDOFF_MS,
          gen: launchGeneration,
          pruneStaging: true
        })
        if (spawned.kind === 'mac') {
          return spawned.handle
        }
        launched = spawned.launched
      } catch (error) {
        if (!(error instanceof DaemonEndpointUnavailableError) || error.reason !== 'occupied') {
          throw error
        }
        console.warn(
          '[daemon] Endpoint was taken by another daemon during startup — adopting it instead'
        )
        return await leaseHandle(createPreservedDaemonHandle(runtimeDir, pidPath))
      }

      try {
        return await leaseHandle(
          { shutdown: () => terminateLaunchedDaemonChild(launched.child) },
          { expectedIdentity: launched.identity }
        )
      } catch (error) {
        if (error instanceof DaemonEndpointOwnershipError) {
          await terminateLaunchedDaemonChild(launched.child)
          unlinkOwnedDaemonPidFile(pidPath, launched.identity.pid, launched.identity.launchNonce)
          throw error
        }
        let pidRecordRemoved = false
        const removeExitedPidRecord = (): void => {
          if (!pidRecordRemoved) {
            pidRecordRemoved = true
            unlinkOwnedDaemonPidFile(pidPath, launched.identity.pid, launched.identity.launchNonce)
          }
        }
        launched.child.once('exit', removeExitedPidRecord)
        if (childProcessHasExited(launched.child)) {
          launched.child.off('exit', removeExitedPidRecord)
          removeExitedPidRecord()
        }
        throw error
      }
    } catch (error) {
      releaseAdoptionClient()
      // A publisher refuses endpoints it cannot prove dead; try adopting the owner before falling back to local PTYs.
      // Recovery time bounds the replacement decision; rescue adoption needs its own usable probe budget.
      if (await probeSocket(socketPath)) {
        console.warn(
          '[daemon] DEGRADED MODE: adopting the daemon that owns the endpoint after a replacement could not publish onto it. Existing sessions keep working; fresh terminals run on the local provider WITHOUT daemon persistence until you restart the daemon (Manage Sessions → Restart).'
        )
        try {
          return await preserveDaemon('degraded-new-pty-fallback')
        } catch {
          // Rescue adoption failed; preserve the original launch error.
        }
      }
      throw error
    }
  }
}
