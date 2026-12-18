import { runHostDaemonLaunch } from '../../startup/quit/host-shutdown-state'
import { randomUUID } from 'node:crypto'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import * as childSpawn from './daemon-launched-child-spawn'
import { beginDaemonAdoption, holdDaemonAdoptionLease } from './daemon-endpoint-adoption'
import { assertNoLiveGuardBeforeSpawn, leaseOrCleanupLaunchedChild } from './daemon-preflight-guard'
import type { DaemonClient } from '../transport/client/daemon-client'
import { createPreservedDaemonHandle } from './daemon-preserved-handle'
import { LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS } from '../../startup/pty-startup/first-window-startup-services'
import * as launchedChild from './daemon-launched-child'
import { getDaemonEntryPath, probeDaemonSocket as probeSocket } from './daemon-launch-paths'
import { materializeRelocatedDaemonHost } from '../executable-host/windows/daemon-host-relocation'
import { pruneDaemonHostStaging } from '../executable-host/windows/daemon-host-prune'
import * as appImageLaunch from '../executable-host/linux/daemon-appimage-launch'
import { resolveAppImageGenerationDaemonLaunch } from '../executable-host/linux/daemon-appimage-generation-launch'
import { waitForAppImageCopyPreExtraction } from '../../cli/appimage/appimage-copy-pre-extraction'
import * as macFork from '../executable-host/macos/macos-daemon-fork-reason'
import { launchMacDaemonFromStableBundle } from '../executable-host/macos/macos-daemon-launchd'
import { DAEMON_RECOVERY_BUDGET_MS } from './daemon-recovery-budget'
import { getDaemonPidPath, type DaemonLauncher, type DaemonProcessHandle } from './daemon-spawner'
import { type DaemonLaunchPolicy, prepareDaemonReplacement } from './daemon-replacement-preflight'
export type { DaemonLaunchPolicy }
import { createSameProtocolHandoverAttempt } from './daemon-live-handover'
import { resolveDaemonFdClosingExec } from './daemon-fd-closing-exec'
import { ensureDaemonSocketDir } from '../endpoint/publication/daemon-socket-endpoint-path'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'

// The fork fallback's readiness wait plus the lease and adapter connects must still fit the gate.
const MAC_STABLE_LAUNCH_HANDOFF_MS =
  LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS - childSpawn.DAEMON_CHILD_STARTUP_TIMEOUT_MS - 5_000

export function createOutOfProcessLauncher(
  runtimeDir: string,
  policy: DaemonLaunchPolicy = {}
): DaemonLauncher {
  const { macosLoginSessionWatch = false, startupTimeoutMs, spawnAdmission } = policy
  return (
    socketPath,
    tokenPath,
    pid,
    nonce,
    callerSignal,
    restartOwner,
    isRestartCanceled,
    replaceReason,
    onIncumbentReplaced,
    knownOwner,
    restartOwnerStopped,
    getKnownOwner
  ) =>
    runHostDaemonLaunch(async (signal) => {
      signal.throwIfAborted()
      const entryPath = getDaemonEntryPath(policy.entryFileName)
      // Adoption and preflight share one absolute recovery budget.
      const launchStartedAtMs = Date.now()
      const recoveryDeadlineMs = launchStartedAtMs + DAEMON_RECOVERY_BUDGET_MS
      const pidPath = pid ?? getDaemonPidPath(runtimeDir)
      const launchNonce = nonce ?? randomUUID()
      // Prove endpoint directories private and ours before adoption or health probes.
      ensureDaemonSocketDir(socketPath)
      const { initialOwner, adoptionIdentity, takeAdoptionClient, releaseAdoptionClient } =
        await beginDaemonAdoption(socketPath, tokenPath, pidPath, recoveryDeadlineMs)
      const leaseHandle = (
        handle: DaemonProcessHandle,
        extra?: { expectedIdentity?: DaemonEndpointIdentity }
      ): Promise<DaemonProcessHandle> =>
        holdDaemonAdoptionLease(handle, { socketPath, tokenPath, pidPath, ...extra })

      const preserveDaemon = (
        mode?: 'degraded-new-pty-fallback',
        reusedClient?: DaemonClient
      ): Promise<DaemonProcessHandle> =>
        holdDaemonAdoptionLease(
          (identity) => createPreservedDaemonHandle(runtimeDir, pidPath, identity, mode),
          {
            socketPath,
            tokenPath,
            pidPath,
            connectedClient: reusedClient ?? takeAdoptionClient() ?? undefined
          }
        )
      try {
        const environment = getAppEnvironment()
        const appImage = appImageLaunch.resolveAppImageDaemonLaunch({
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
        const assertNoLiveGuard = () =>
          assertNoLiveGuardBeforeSpawn(getKnownOwner, onIncumbentReplaced)
        const spawnDaemonProcess = async (
          overrides: Partial<typeof launchParams> & {
            macLabelSuffix?: string
            stagedMacHandover?: boolean
            incumbentIsMacLaunchd?: boolean
            macDeadlineMs: number
            gen: typeof extractedGeneration
            pruneStaging?: boolean
            checkLiveGuard?: boolean
          }
        ) => {
          signal?.throwIfAborted()
          if (overrides.checkLiveGuard) {
            assertNoLiveGuard()
          }
          const targetParams = { ...launchParams, ...overrides }
          const macResult = await launchMacDaemonFromStableBundle(
            {
              ...targetParams,
              recovery:
                restartOwner && isRestartCanceled
                  ? {
                      owner: restartOwner,
                      isCanceled: () => signal?.aborted === true || isRestartCanceled()
                    }
                  : undefined,
              runtimeDir,
              macLaunchdLabelSuffix: overrides.macLabelSuffix,
              stagedMacHandover: overrides.stagedMacHandover,
              entryFileName: policy.entryFileName
            },
            overrides.macDeadlineMs,
            signal
          )
          if (macResult.kind === 'launched') {
            return { kind: 'mac' as const, handle: macResult.handle }
          }
          // Never downgrade a healthy packaged macOS launchd incumbent to an Electron fork during staged handover.
          if (
            overrides.stagedMacHandover &&
            overrides.incumbentIsMacLaunchd !== false &&
            macFork.macDaemonForkDowngradesLaunchd(macResult.reason)
          ) {
            return { kind: 'declined' as const, reason: macResult.reason }
          }
          const relocatedHost = await materializeRelocatedDaemonHost()
          if (overrides.pruneStaging) {
            void pruneDaemonHostStaging()
          }
          const [fdClosingExec, rustPtyHostBin] = await Promise.all([
            resolveDaemonFdClosingExec(),
            policy.entryFileName === 'daemon-relay-entry.js'
              ? Promise.resolve(undefined)
              : childSpawn.resolveAotDaemonRustPtyHostBin(relocatedHost?.execPath)
          ])
          signal?.throwIfAborted()
          const launched = await launchedChild.launchDaemonChild(
            {
              ...targetParams,
              forkEntryPath: relocatedHost ? relocatedHost.entryPath : entryPath,
              relocatedExecPath: relocatedHost?.execPath,
              appImage: relocatedHost ? undefined : (appImage ?? undefined),
              extractedGeneration: overrides.gen ?? undefined,
              fdClosingExec,
              rustPtyHostBin,
              beforeSpawn: overrides.checkLiveGuard ? assertNoLiveGuard : undefined
            },
            signal
          )
          return { kind: 'child' as const, launched }
        }
        const refreshAppImageGeneration = async () => {
          if (
            generation &&
            'fallback' in generation &&
            generation.fallback === 'no-extracted-copy' &&
            (await waitForAppImageCopyPreExtraction())
          ) {
            generation = resolveGeneration()
          }
          return generation && 'launch' in generation ? generation.launch : null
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
                launchStaged: async (socketPath, tokenPath, pidPath, launchOptions) => {
                  const staged = await spawnDaemonProcess({
                    socketPath,
                    tokenPath,
                    pidPath,
                    launchNonce: randomUUID(),
                    macLabelSuffix: policy.macLaunchdLabelSuffix,
                    stagedMacHandover: true,
                    incumbentIsMacLaunchd: macFork.isMacLaunchdIncumbentIdentity(
                      launchOptions?.incumbentIdentity,
                      launchParams.userDataPath
                    ),
                    macDeadlineMs: launchStartedAtMs + MAC_STABLE_LAUNCH_HANDOFF_MS,
                    gen: await refreshAppImageGeneration()
                  })
                  if (staged.kind === 'declined') {
                    throw new Error(
                      `macOS launchd staged launch declined: ${staged.reason ?? 'unknown'}`
                    )
                  }
                  return staged.kind === 'mac'
                    ? staged.handle
                    : launchedChild.launchedDaemonHandle(staged.launched)
                }
              })
        signal?.throwIfAborted()
        const preservedHandle = await prepareDaemonReplacement({
          runtimeDir,
          socketPath,
          tokenPath,
          entryPath:
            extractedGeneration?.identityPath ??
            (appImage ? appImageLaunch.appImageDaemonIdentityPath(appImage) : entryPath),
          recoveryDeadlineMs,
          attributedReason: replaceReason ?? null,
          initialOwner,
          knownOwner,
          getKnownOwner,
          restartOwner,
          restartOwnerStopped,
          isRestartCanceled,
          isRestartInFlight: policy.isRestartInFlight,
          adoptionIdentity,
          releaseAdoptionClient,
          takeAdoptionClient,
          preserveDaemon,
          tryLiveHandover,
          launchNonce,
          signal,
          onIncumbentReplaced
        })
        if (preservedHandle) {
          return preservedHandle
        }
        assertNoLiveGuard()

        const launchGeneration = await refreshAppImageGeneration()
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
            pruneStaging: true,
            checkLiveGuard: true
          })
          if (spawned.kind === 'mac') {
            return spawned.handle
          }
          launched = spawned.launched
        } catch (error) {
          if (
            !(error instanceof launchedChild.DaemonEndpointUnavailableError) ||
            error.reason !== 'occupied'
          ) {
            throw error
          }
          console.warn(
            '[daemon] Endpoint was taken by another daemon during startup — adopting it instead'
          )
          return await preserveDaemon()
        }

        return await leaseOrCleanupLaunchedChild({
          launched,
          pidPath,
          leaseHandle,
          onIncumbentReplaced
        })
      } catch (error) {
        releaseAdoptionClient()
        if (signal?.aborted) {
          throw error
        }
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
    }, callerSignal)
}
