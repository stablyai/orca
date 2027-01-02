import { runHostDaemonLaunch } from '../../host/host-shutdown-state'
import { randomUUID } from 'node:crypto'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import * as childSpawn from './daemon-launched-child-spawn'
import { beginDaemonAdoption, holdDaemonAdoptionLease } from './daemon-endpoint-adoption'
import * as preflightGuard from './daemon-preflight-guard'
import { createLaunchGuard } from './daemon-guard-liveness'
import type { DaemonClient } from '../transport/client/daemon-client'
import { createPreservedDaemonHandle } from './daemon-preserved-handle'
import * as launchedChild from './daemon-launched-child'
import { getDaemonEntryPath, probeDaemonSocket as probeSocket } from './daemon-launch-paths'
import { materializeRelocatedDaemonHost } from '../executable-host/windows/daemon-host-relocation'
import { pruneDaemonHostStaging } from '../executable-host/windows/daemon-host-prune'
import { noteDaemonStartStage } from '../observability/daemon-start-failure-event'
import { watchBunDaemonCrashes } from './bun-daemon-crash'
import * as serverHost from '../executable-host/linux/orcad-bun-daemon'
import * as appImageLaunch from '../executable-host/linux/daemon-appimage-launch'
import * as generationLaunch from '../executable-host/linux/daemon-appimage-generation-launch'
import {
  getAppImageCopyProblem,
  waitForAppImageCopyPreExtraction
} from '../../cli/appimage/appimage-copy-pre-extraction'
import { trackAppImageCopyMissing } from '../../telemetry/appimage-copy-telemetry'
import { setRunningAppImageGenerationRoot } from '../../cli/appimage/appimage-running-generation'
import * as macFork from '../executable-host/macos/macos-daemon-fork-reason'
import type { MacDaemonStartTrace } from '../executable-host/macos/macos-daemon-launch-job'
import * as macLaunch from '../executable-host/macos/macos-stable-daemon-launch'
import { trackMacDaemonStart } from '../observability/mac-daemon-start-telemetry-event'
import { noteMacDaemonEnd } from '../observability/mac-daemon-end'
import { helperForDaemon } from '../observability/daemon-runtime-health'
import {
  hasFreeMacDaemonSlot,
  type ReleasedMacDaemonJob
} from '../executable-host/macos/macos-daemon-job-state'
import { DAEMON_RECOVERY_BUDGET_MS } from './daemon-recovery-budget'
import type { AsideChatDaemon } from './daemon-spawner-types'
import { getDaemonPidPath, type DaemonLauncher, type DaemonProcessHandle } from './daemon-spawner'
import { type DaemonLaunchPolicy, prepareDaemonReplacement } from './daemon-replacement-preflight'
import { createSameProtocolHandoverAttempt } from './daemon-live-handover'
import { moveChatDaemonBack } from './daemon-move-aside'
import { wantedDaemonRuntime } from './daemon-wanted-runtime'
import { resolveDaemonFdClosingExec } from './daemon-fd-closing-exec'
import { ensureDaemonSocketDir } from '../endpoint/publication/daemon-socket-endpoint-path'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'

export function createOutOfProcessLauncher(
  runtimeDir: string,
  policy: DaemonLaunchPolicy = {}
): DaemonLauncher {
  const { macosLoginSessionWatch = false, startupTimeoutMs, spawnAdmission } = policy
  return ({
    socketPath,
    tokenPath,
    pidPath: requestedPidPath,
    launchNonce: requestedLaunchNonce,
    signal: callerSignal,
    restartOwner,
    isRestartCanceled,
    replaceReason,
    onIncumbentReplaced,
    knownOwner,
    restartOwnerStopped,
    getKnownOwner
  }) =>
    runHostDaemonLaunch(async (signal) => {
      signal.throwIfAborted()
      // Adoption and preflight share one absolute recovery budget.
      const launchStartedAtMs = Date.now()
      const recoveryDeadlineMs = launchStartedAtMs + DAEMON_RECOVERY_BUDGET_MS
      const pidPath = requestedPidPath ?? getDaemonPidPath(runtimeDir)
      const ownEntryPath = getDaemonEntryPath(policy.entryFileName)
      const server = await serverHost.resolveServerDaemonHost(ownEntryPath, pidPath)
      const entryPath = server?.entryPath ?? ownEntryPath
      const launchNonce = requestedLaunchNonce ?? randomUUID()
      // Prove endpoint directories private and ours before adoption or health probes.
      ensureDaemonSocketDir(socketPath)
      const onLiveOwnerObserved: NonNullable<Parameters<typeof beginDaemonAdoption>[4]> = (o) =>
        onIncumbentReplaced?.(o, { unprovenLiveOwner: true })
      const { initialOwner, adoptionIdentity, takeAdoptionClient, releaseAdoptionClient } =
        await beginDaemonAdoption(
          socketPath,
          tokenPath,
          pidPath,
          recoveryDeadlineMs,
          onLiveOwnerObserved
        )
      const leaseBase = { socketPath, tokenPath, pidPath, onLiveOwnerObserved }
      const leaseHandle = (
        handle: DaemonProcessHandle,
        extra?: { expectedIdentity?: DaemonEndpointIdentity }
      ): Promise<DaemonProcessHandle> => holdDaemonAdoptionLease(handle, { ...leaseBase, ...extra })
      const preserveDaemon = (mode?: 'degraded-new-pty-fallback', reusedClient?: DaemonClient) =>
        holdDaemonAdoptionLease(
          (id) => createPreservedDaemonHandle(runtimeDir, pidPath, id, mode),
          { ...leaseBase, connectedClient: reusedClient ?? takeAdoptionClient() ?? undefined }
        )
      let movedAside: AsideChatDaemon | undefined
      try {
        const isTerminalDaemon = policy.entryFileName !== 'daemon-relay-entry.js'
        const noteStage = isTerminalDaemon ? noteDaemonStartStage : () => {}
        const crashes = isTerminalDaemon
          ? await watchBunDaemonCrashes(
              runtimeDir,
              Boolean(replaceReason || restartOwner),
              onIncumbentReplaced,
              adoptionIdentity?.launchNonce
            )
          : null
        const environment = getAppEnvironment()
        const appVersion = environment.getVersion()
        const appImage = appImageLaunch.resolveAppImageDaemonLaunch({
          entryPath,
          appPath: environment.getAppPath(),
          appVersion
        })
        const resolveGeneration = () =>
          generationLaunch.resolveAppImageGenerationDaemonLaunch({ entryPath, appVersion })
        let generation = await resolveGeneration()
        const extractedGeneration = generation && 'launch' in generation ? generation.launch : null
        // Bind before the spawn: serve unpacks the copy only after its daemon starts.
        setRunningAppImageGenerationRoot(generation?.generationRoot)
        const launchParams = {
          entryPath,
          ...server,
          userDataPath: environment.getPath('userData'),
          socketPath,
          tokenPath,
          pidPath,
          launchNonce,
          macosLoginSessionWatch,
          startupTimeoutMs,
          spawnAdmission
        }
        macLaunch.noteMacDaemonJitUse(policy)
        const guard = createLaunchGuard(leaseBase, getKnownOwner, onIncumbentReplaced, signal)
        const guardLive = (check?: boolean) => (check ? guard.assertNoLive() : undefined)
        const spawnDaemonProcess = async (
          overrides: Partial<typeof launchParams> & {
            macLabelSuffix?: string
            stagedMacHandover?: boolean
            incumbentIsMacLaunchd?: boolean
            gen: typeof extractedGeneration
            pruneStaging?: boolean
            checkLiveGuard?: boolean
            onPreviousJob?: (job: ReleasedMacDaemonJob) => void
          }
        ) => {
          signal?.throwIfAborted()
          guardLive(overrides.checkLiveGuard)
          const targetParams = { ...launchParams, ...overrides }
          const macRecovery =
            restartOwner && isRestartCanceled
              ? {
                  owner: restartOwner,
                  isCanceled: () => Boolean(signal?.aborted || isRestartCanceled())
                }
              : undefined
          const startedAt = performance.now()
          const trace: MacDaemonStartTrace = { runtime: 'node' }
          const noteMacStart = (
            outcome: 'launchd' | 'fork' | 'handover_declined',
            reason?: macFork.MacDaemonForkReason
          ): void => {
            if (policy.entryFileName !== 'daemon-relay-entry.js') {
              const durationMs = performance.now() - startedAt
              const { userDataPath } = targetParams
              void trackMacDaemonStart({ userDataPath, outcome, reason, trace, durationMs })
            }
          }
          const macResult = await macLaunch.launchMacDaemonFromStableBundle(
            {
              ...targetParams,
              recovery: macRecovery,
              onProgress: policy.onMacDaemonProgress,
              runtimeDir,
              macLaunchdLabelSuffix: overrides.macLabelSuffix,
              stagedMacHandover: overrides.stagedMacHandover,
              entryFileName: policy.entryFileName,
              trace,
              beforeSpawn: overrides.checkLiveGuard ? guard.assertNoLive : undefined,
              onLiveOwnerObserved: overrides.stagedMacHandover ? undefined : onLiveOwnerObserved
            },
            // A desktop profile gate precedes the signed launch, including staged handovers.
            policy.beforeDaemonSpawn
              ? undefined
              : launchStartedAtMs + macLaunch.MAC_STABLE_LAUNCH_HANDOFF_MS,
            signal
          )
          policy.onMacDaemonProgress?.(
            macResult.kind === 'launched' ? 'daemon-ready' : 'daemon-fallback'
          )
          if (macResult.kind === 'launched') {
            noteMacStart('launchd')
            return { kind: 'mac' as const, handle: macResult.handle }
          }
          guardLive(overrides.checkLiveGuard)
          // Never downgrade a healthy packaged macOS launchd incumbent to an Electron fork during staged handover.
          if (
            overrides.stagedMacHandover &&
            overrides.incumbentIsMacLaunchd !== false &&
            macFork.macDaemonForkDowngradesLaunchd(macResult.reason)
          ) {
            noteMacStart('handover_declined', macResult.reason)
            return { kind: 'declined' as const, reason: macResult.reason }
          }
          const relocatedHost = await materializeRelocatedDaemonHost()
          void (overrides.pruneStaging && pruneDaemonHostStaging())
          const [fdClosingExec, rustPtyHostBin] = await Promise.all([
            resolveDaemonFdClosingExec(),
            policy.entryFileName === 'daemon-relay-entry.js'
              ? undefined
              : childSpawn.resolveAotDaemonRustPtyHostBin(entryPath, relocatedHost?.execPath)
          ])
          signal?.throwIfAborted()
          const launched = await launchedChild.launchDaemonChild(
            {
              ...targetParams,
              forkEntryPath: relocatedHost ? relocatedHost.entryPath : targetParams.entryPath,
              relocatedExecPath: relocatedHost?.execPath,
              appImage: relocatedHost ? undefined : (appImage ?? undefined),
              extractedGeneration: overrides.gen ?? undefined,
              fdClosingExec,
              rustPtyHostBin,
              beforeSpawn: overrides.checkLiveGuard ? guard.assertNoLive : undefined
            },
            signal
          )
          noteMacStart('fork', macResult.reason)
          return { kind: 'child' as const, launched }
        }
        const refreshAppImageGeneration = async () => {
          if (
            generation &&
            'fallback' in generation &&
            generation.fallback === 'no-extracted-copy'
          ) {
            if (await waitForAppImageCopyPreExtraction()) {
              generation = await resolveGeneration()
            } else {
              trackAppImageCopyMissing(getAppImageCopyProblem())
            }
          }
          if (!generation || 'fallback' in generation) {
            const ownCopy = { entryPath, appVersion }
            generation =
              (await generationLaunch.resolveRunningCopyDaemonLaunch(ownCopy)) ?? generation
          }
          return generation && 'launch' in generation ? generation.launch : null
        }
        // A relaunch while the app runs does not scan for older daemons, so nothing would fetch its terminals.
        const mayMoveAside = !getKnownOwner && restartOwner === undefined && !replaceReason
        const incumbentIsMacLaunchd = macFork.isMacLaunchdIncumbentIdentity(
          adoptionIdentity,
          launchParams.userDataPath
        )
        const tryLiveHandover =
          policy.entryFileName === 'daemon-relay-entry.js'
            ? undefined
            : createSameProtocolHandoverAttempt({
                runtimeDir,
                socketPath,
                tokenPath,
                pidPath,
                leaseHandle,
                mayMoveAside,
                hasLaunchSlot: async () =>
                  !incumbentIsMacLaunchd ||
                  hasFreeMacDaemonSlot(launchParams.userDataPath, policy.macLaunchdLabelSuffix),
                launchStaged: async (sPath, tPath, pPath, launchOpts) => {
                  if (policy.beforeDaemonSpawn) {
                    await policy.beforeDaemonSpawn()
                  }
                  const staged = await spawnDaemonProcess({
                    socketPath: sPath,
                    tokenPath: tPath,
                    pidPath: pPath,
                    launchNonce: randomUUID(),
                    macLabelSuffix: policy.macLaunchdLabelSuffix,
                    stagedMacHandover: true,
                    incumbentIsMacLaunchd: macFork.isMacLaunchdIncumbentIdentity(
                      launchOpts?.incumbentIdentity,
                      launchParams.userDataPath
                    ),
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
        const hang = serverHost.watchForHang(
          server,
          replaceReason,
          crashes?.onIncumbentReplaced ?? onIncumbentReplaced
        )
        noteStage('check_running')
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
          preserveUnresponsiveWork: policy.preserveUnresponsiveWork,
          adoptionIdentity,
          releaseAdoptionClient,
          takeAdoptionClient,
          preserveDaemon,
          tryLiveHandover:
            tryLiveHandover &&
            (async (handoverOptions) => {
              const result = await tryLiveHandover(handoverOptions)
              movedAside = result.status === 'moved-aside' ? result.aside : undefined
              return result
            }),
          wantedRuntime: () =>
            isTerminalDaemon && !server && !generation && !appImage
              ? wantedDaemonRuntime(policy, entryPath)
              : Promise.resolve(null),
          launchNonce,
          signal,
          onIncumbentReplaced: hang.onIncumbentReplaced
        })
        if (preservedHandle) {
          return preservedHandle
        }
        if (policy.beforeDaemonSpawn) {
          await policy.beforeDaemonSpawn()
          signal.throwIfAborted()
        }
        await guard.settle()
        if (await crashes?.beforeSpawn(movedAside ? null : initialOwner)) {
          generation = await resolveGeneration()
        }

        noteStage('launch')
        const launchGeneration = await refreshAppImageGeneration()
        generationLaunch.warnAppImageGenerationFallback(generation, appImage !== null)
        let launched: launchedChild.LaunchedDaemonChild
        let previousJob: ReleasedMacDaemonJob | undefined
        try {
          const spawned = await spawnDaemonProcess({
            ...(await hang.nodeHost()),
            macLabelSuffix: policy.macLaunchdLabelSuffix,
            // The moved daemon still holds a launchd slot, and a fork must not succeed it.
            ...(movedAside ? { stagedMacHandover: true, incumbentIsMacLaunchd } : {}),
            gen: launchGeneration,
            pruneStaging: true,
            checkLiveGuard: true,
            onPreviousJob: (job) => {
              previousJob ??= job
            }
          })
          if (spawned.kind === 'mac') {
            return spawned.handle
          }
          launched = preflightGuard.requireLaunchedDaemonChild(spawned)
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
        } finally {
          if (crashes && !movedAside) {
            const how = crashes.howEnded(initialOwner)
            noteMacDaemonEnd(initialOwner, previousJob, how, (nonce) => !!helperForDaemon(nonce))
          }
        }
        return await preflightGuard.leaseOrCleanupLaunchedChild({
          launched,
          pidPath,
          leaseHandle,
          onIncumbentReplaced
        })
      } catch (error) {
        releaseAdoptionClient()
        if (movedAside) {
          await moveChatDaemonBack(runtimeDir, movedAside)
          signal.throwIfAborted()
          console.warn('[daemon] Keeping the running terminal daemon: its successor failed', error)
          return await preserveDaemon()
        }
        const rescued = await preflightGuard.rescuePreserveAfterLaunchError({
          socketPath,
          signal,
          probeSocket,
          preserveDaemon
        })
        if (!rescued) {
          throw error
        }
        return rescued
      }
    }, callerSignal)
}
