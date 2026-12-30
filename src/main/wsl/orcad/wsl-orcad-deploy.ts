import {
  endOrcadLaunchBlockStreaksOn,
  orcadRecoveryRefusalError
} from '../../managed-server/activation/orcad-launch-blocked'
import type { WslOrcadLaunch, WslOrcadDeployOptions } from './wsl-orcad-launch-contract'
/** Reuses SSH installation, activation journals/fences and admission over wsl.exe. The connection pairs through the reported loopback port. */
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { ORCAD_MANAGED_REMOTE_PORT } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { ServeReadiness } from '../../server/serve-readiness'
import { recoverInterruptedOrcadActivation } from '../../managed-server/activation/orcad-activation-recovery'
import { readOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record-store'
import { materializeOrcadArtifact } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { orcadBoundPort } from '../../managed-server/lifecycle/orcad-managed-bound-port'
import { computeLocalOrcadBuildHash } from '../../managed-server/install/orcad-local-build-hash'
import { resolveOrcadSlotIdentity } from '../../managed-server/activation/orcad-recovery-slot'
import { managedOrcadSlot } from '../../managed-server/lifecycle/orcad-managed-runtime-context'
import { isWaitingOrcadUpdateDeferral } from '../../managed-server/lifecycle/updates/orcad-managed-auto-update'
import { clearOrcadUpdateFailedThisLaunch } from '../../managed-server/lifecycle/updates/orcad-managed-update-failure-memory'
import type { OrcadUpdateIntent } from '../../managed-server/lifecycle/updates/orcad-managed-update-decision'
import type { OrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { errorMessage } from '../../../shared/errors/error-message'
import { pruneWslOrcadVersionsUntilClean } from './wsl-orcad-version-gc-memo'
import { pruneSupersededOrcadCandidates } from '../../managed-server/lifecycle/orcad-managed-version-gc'
import { refuseUninstalled } from './wsl-orcad-install-refusal'
import type { OrcadDeployOptions } from '../../managed-server/install/orcad-remote-deploy'
import { isWslMoveUnderwayOnHost } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves'
import { readLocalFullVersion } from '../../managed-server/install/remote-versioned-install'
import { createWslDistroHolder } from '../discovery/wsl-distro-holder'

import { defaultWslOrcadEnvironmentId, wslOrcadHostTarget } from './wsl-orcad-environment-id'
import {
  readWslDistroRegistryIdShared,
  rereadWslDistroRegistryIdShared
} from '../discovery/wsl-distro-registry-id'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'
import { createWslOrcadHostTransport } from './wsl-orcad-host-transport'
import { holdWslDistroWithContext } from './wsl-orcad-held-context'
import { wakeThenProbeWslOrcad } from './wsl-orcad-active-wake'
import { deployWslOrcadWithOneFence } from './wsl-orcad-one-fence-deploy'
import { removeFailedFreshWslOrcadInstall } from './wsl-orcad-failed-install-removal'
import { probeWslActiveOrcad, readWslOrcadPid } from './wsl-orcad-active-probe'
import { relaunchUnlessMoveReady } from './wsl-orcad-host-relaunch'
import { wslOrcadConnectStateHints } from './connection/wsl-orcad-connect-state-snapshot'
import { readWslOrcadIncumbent, type WslOrcadIncumbent } from './wsl-orcad-incumbent'
import { adoptUnrecordedWslOrcad } from './wsl-orcad-instance-adoption'
import {
  admitWslOrcadLaunch,
  readRestoredWslOrcadRecord,
  recordWslOrcadUpdateFailure,
  wslOrcadDeferredUpdate,
  wslOrcadDeferralFailure,
  wslOrcadDeployPolicy
} from './wsl-orcad-update-admission'
import {
  chooseWslOrcadRuntime,
  deployWslOrcadRuntime,
  leaveUnansweredWslBunServer,
  noteUnansweredWslServer,
  wakeWslBunServer
} from './wsl-orcad-runtime-choice'
import { OrcadActiveReadinessError } from '../../managed-server/activation/orcad-active-readiness'
import { withLeftoversSetAside } from './wsl-orcad-set-aside-leftovers'
import { withOwnBuildLaunchEnv } from './wsl-orcad-own-build-launch-env'
import { WSL_NODE_RUNTIME_DOWNLOAD_BUDGET } from '../execution/wsl-node-runtime-download-budget'

/** Until the persisted deployment record assigns one, the environment is keyed per distro. */
export { defaultWslOrcadEnvironmentId }
const userDataPath = (): string => getAppEnvironment().getPath('userData')

export async function deployAndLaunchWslOrcad(
  distro: string,
  options: WslOrcadDeployOptions = {}
): Promise<WslOrcadLaunch> {
  const name = distro.trim()
  if (!name) {
    throw new Error('A WSL distro name is required')
  }
  const target = wslOrcadHostTarget(name, options)
  const conn = options.createTransport?.(target) ?? createWslOrcadHostTransport({ target })
  try {
    return await launchOverTransport(name, target, withLeftoversSetAside(conn, options), options)
  } catch (error) {
    // Its process runs but published no usable readiness: the next connect checks whether it hangs.
    if (error instanceof OrcadActiveReadinessError && error.verdict === 'rejected') {
      noteUnansweredWslServer(name)
    }
    throw error
  } finally {
    conn.dispose?.()
  }
}

async function launchOverTransport(
  name: string,
  target: WslOrcadHostTarget,
  transport: OrcadHostTransport,
  options: WslOrcadDeployOptions
): Promise<WslOrcadLaunch> {
  const { signal, onStep = () => {} } = options
  const ownBuildVersions = new Set<string>()
  // Set by the serving probe; readyLaunch reads the pid itself for any other version.
  let probed: { fullVersion: string; pid: number | null } | null = null
  const conn = withOwnBuildLaunchEnv(transport, (version) => ownBuildVersions.has(version))
  // Acquire a holder before launch or WSL can idle-stop orcad's distro.
  const holder = options.holder ?? createWslDistroHolder({ userDataPath: userDataPath() })
  // Read GUID alongside deploy; failure leaves the record without one. A cached one hides a replacement.
  const readId = options.recordedDistroId
    ? rereadWslDistroRegistryIdShared
    : readWslDistroRegistryIdShared
  let distroId = (options.readRegistryId ?? readId)(name).catch(() => null)
  // No starting-distro stage: the Add boots a cold distro and says so before this; holding one never boots it.
  onStep('host-facts')
  const first = await holdWslDistroWithContext(name, target, conn, holder, options, distroId)
  const { connectState, launchIdentity } = first
  let context = first.context
  const hints = wslOrcadConnectStateHints(connectState, context.activationRecord)
  const slot = managedOrcadSlot(context, ORCAD_MANAGED_REMOTE_PORT, signal)
  onStep('recovery')
  const recovery = await recoverInterruptedOrcadActivation(slot, connectState ?? undefined)
  if (recovery.outcome === 'pending' || recovery.outcome === 'refused') {
    // A guard refusal keeps its verdict, so a lasting one ends the retry ladder.
    throw orcadRecoveryRefusalError(recovery)
  }
  if (recovery.outcome === 'recovered') {
    context = { ...context, activationRecord: await readOrcadActivationRecord(slot) }
  }
  // Adopt unrecorded orcad before deploy/wake or its instance lock blocks launch.
  const adoption = await adoptUnrecordedWslOrcad(
    slot,
    name,
    context.activationRecord,
    undefined,
    hints.instanceLock(context.activationRecord)
  )
  if (adoption.outcome === 'adopted') {
    context = { ...context, activationRecord: adoption.record }
  }
  context = {
    ...context,
    activationRecord: await leaveUnansweredWslBunServer(slot, name, context.activationRecord)
  }
  await refuseUninstalled(name, options, holder, launchIdentity, context)
  options.onStage?.('installing-server')
  onStep('install-check')
  const localOrcadDir = await materializeOrcadArtifact(context.serverTarget, {
    signal,
    trustVerificationRecord: true,
    ...(options.templateDir ? { templateDir: options.templateDir } : {})
  })
  const appVersion = getAppEnvironment().getVersion()
  const failureHost = { kind: 'wsl', id: target.id } as const
  const choice = await chooseWslOrcadRuntime(context, await readLocalFullVersion(localOrcadDir))
  const { version: candidateVersion, switchesRuntime } = choice
  ownBuildVersions.add(choice.bundled).add(candidateVersion)
  const intent = options.intent ?? 'connect'
  const admit = (record: OrcadActivationRecord, admitIntent: OrcadUpdateIntent) =>
    admitWslOrcadLaunch(
      {
        slot,
        record,
        candidateVersion,
        appVersion,
        host: failureHost,
        intent: admitIntent,
        moveRunning: isWslMoveUnderwayOnHost(userDataPath(), name)
      },
      name,
      readyLaunch
    )
  const admitted = await admit(context.activationRecord, intent)
  if ('outcome' in admitted) {
    return admitted
  }
  context = { ...context, activationRecord: admitted }
  const incumbentVersion = context.activationRecord.active
  // Only version changes need incumbent census; same-version connects deploy as no-ops.
  const incumbent: WslOrcadIncumbent | null =
    incumbentVersion && incumbentVersion !== candidateVersion
      ? await (options.readIncumbent ?? readWslOrcadIncumbent)({
          context,
          slot,
          paired: options.pairedOffer ?? null,
          assessChatRestart: intent !== 'connect' || switchesRuntime,
          keepRunningTurns: switchesRuntime,
          candidateVersion
        })
      : null
  const deployOnce = (extra: Partial<OrcadDeployOptions>) => {
    const input = {
      ...slot,
      conn,
      localOrcadDir,
      target: context.serverTarget,
      ...wslOrcadDeployPolicy(context, appVersion, intent, options.pastLiveTerminals),
      ...(incumbent
        ? {
            census: incumbent.census,
            recountCensus: incumbent.recount,
            releaseIncumbentAdmission: incumbent.releaseAdmission
          }
        : {}),
      appVersion,
      recordedNodeRuntimeProbe: true,
      localWslHost: true,
      nodeRuntimeDownload: {
        ...WSL_NODE_RUNTIME_DOWNLOAD_BUDGET,
        onDownload: options.onNodeDownload
      },
      onInstallLockWait: options.onInstallLockWait,
      ...extra
    }
    return deployWslOrcadRuntime(input, choice).catch((error: unknown) => {
      if (!signal?.aborted) {
        recordWslOrcadUpdateFailure(failureHost, incumbentVersion, {
          code: 'orcad_update_failed',
          reason: errorMessage(error)
        })
      }
      throw error
    })
  }
  onStep('launch')
  const { deployed, woken } =
    (await wakeWslBunServer(slot, target, choice, incumbentVersion)) ??
    (await deployWslOrcadWithOneFence(
      slot,
      deployOnce,
      hints.deployPreRead(context.activationRecord)
    ))
  if (deployed.outcome === 'installed-not-activated') {
    await removeFailedFreshWslOrcadInstall(slot, deployed)
    const failure = wslOrcadDeferralFailure(deployed)
    recordWslOrcadUpdateFailure(failureHost, incumbentVersion, failure)
    const restored =
      incumbentVersion && failure ? await readRestoredWslOrcadRecord(slot, incumbentVersion) : null
    if (restored) {
      // After rollback proof, serve the restored incumbent on this connect too.
      const retried = await admit(restored, 'connect')
      if ('outcome' in retried) {
        return retried
      }
    }
    const deferredUpdate = await wslOrcadDeferredUpdate(slot, deployed, appVersion, {
      version: incumbentVersion,
      census: incumbent?.census
    })
    // Live-terminal deferrals keep the incumbent serving until Update/Force.
    if (
      incumbentVersion &&
      incumbent?.readiness &&
      isWaitingOrcadUpdateDeferral(deployed.code) &&
      // Another client may have activated since census; refuse stale incumbent assumptions.
      (await readOrcadActivationRecord(slot)).active === incumbentVersion
    ) {
      const serving = {
        fullVersion: incumbentVersion,
        readiness: incumbent.readiness
      }
      await pruneSupersededOrcadCandidates(slot, context.serverTarget, deployed.fullVersion)
      return { ...(await readyLaunch(serving)), deferredUpdate }
    }
    const launchBlocked = deployed.launchBlocked ?? incumbent?.launchBlocked
    return {
      outcome: 'deferred',
      distro: name,
      ...deferredUpdate,
      ...(launchBlocked ? { launchBlocked } : {}),
      ...(deployed.quotedError ? { quotedError: deployed.quotedError } : {})
    }
  }
  clearOrcadUpdateFailedThisLaunch(failureHost)
  options.onStage?.('connecting')
  onStep('readiness')
  const buildHash =
    deployed.fullVersion === choice.bundled
      ? computeLocalOrcadBuildHash(localOrcadDir)
      : (await resolveOrcadSlotIdentity(slot, deployed.fullVersion)).buildHash
  const probe = async () => {
    const answer = await probeWslActiveOrcad(context, buildHash, deployed.fullVersion, signal)
    probed = { fullVersion: deployed.fullVersion, pid: answer.pid }
    return answer
  }
  const served =
    deployed.outcome === 'already-active'
      ? await wakeThenProbeWslOrcad({ slot, distro: name, woken }, options, probe)
      : await probe()
  const relaunch = await relaunchUnlessMoveReady({
    environmentId: target.id,
    context,
    slot,
    fullVersion: deployed.fullVersion,
    paired: options.pairedOffer ?? null,
    moveRunning: () => isWslMoveUnderwayOnHost(userDataPath(), name),
    readIncumbent: options.readIncumbent,
    launch: served.launch,
    connectDistroId: await distroId,
    rereadDistroId: () =>
      (distroId = (options.readRegistryId ?? rereadWslDistroRegistryIdShared)(name)),
    reprobe: probe
  })
  if (relaunch?.ready === false) {
    return { outcome: 'deferred', distro: name, ...relaunch.deferredUpdate }
  }
  const readiness = relaunch?.readiness ?? served.readiness
  onStep('prune')
  await pruneWslOrcadVersionsUntilClean(target.id, {
    slot,
    serverTarget: context.serverTarget,
    activeVersion: deployed.fullVersion,
    readiness
  })
  const ready = await readyLaunch({ fullVersion: deployed.fullVersion, readiness })
  return { ...ready, ...(relaunch?.deferredUpdate && { deferredUpdate: relaunch.deferredUpdate }) }

  async function readyLaunch(serving: {
    fullVersion: string
    readiness: ServeReadiness
  }): Promise<Extract<WslOrcadLaunch, { outcome: 'ready' }>> {
    // Every ready connect ends here, adopted or already serving included: the host serves.
    endOrcadLaunchBlockStreaksOn(transport)
    // The serving probe already read it; an admission that serves an incumbent did not.
    const pid =
      probed?.fullVersion === serving.fullVersion
        ? probed.pid
        : await readWslOrcadPid(context, serving.fullVersion, signal)
    return {
      outcome: 'ready',
      distro: name,
      distroId: await distroId,
      port: orcadBoundPort(serving.readiness) ?? ORCAD_MANAGED_REMOTE_PORT,
      fullVersion: serving.fullVersion,
      pid,
      readiness: serving.readiness,
      ...launchIdentity,
      ...(adoption.outcome === 'adopted'
        ? { adoptedInstance: { version: adoption.version, pid: adoption.pid } }
        : {})
    }
  }
}
