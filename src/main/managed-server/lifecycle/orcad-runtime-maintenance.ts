import {
  assertManagedOrcadConnected,
  assertManagedOrcadSshOffer,
  managedOrcadDisconnectRevision
} from './orcad-managed-update-disconnect'
import {
  currentOrcadUpdateTransportRepair,
  finishOrcadUpdateTransportRepair,
  recordOrcadUpdateTransportRepair,
  repairOrcadUpdateTransport,
  resumeOrcadUpdateTransportRepair
} from './orcad-update-transport-repair'
import { OrcadStopDispatchRefusedError } from './orcad-managed-remote-stop'
import { errorMessage } from '#shared/errors/error-message'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  getOrcadSshDeployment,
  redactRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type {
  OrcadManagedDeployResult,
  OrcadManagedPastLiveTerminals,
  OrcadManagedUpdateOffer
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { track } from '../../telemetry/client'
import { observeManagedUpdatePromise } from '../../telemetry/remote-outcome-rollup'

import { materializeOrcadArtifact } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import { holdWslForSshUpgrade } from '../../wsl/execution/wsl-ssh-upgrade-hold'
import { wakeAlreadyActiveOrcad } from './orcad-already-active-wake'
import {
  clearManagedOrcadUpdateDeferral,
  recordManagedOrcadUpdateDeferral
} from './orcad-managed-update-deferrals'

import {
  isForceableOrcadDeferral,
  managedOrcadSlot,
  probeManagedOrcadReadiness,
  resolveLinkedOrcadContext
} from './orcad-managed-runtime-context'

import type { requireManagedOrcadEnvironment } from './orcad-managed-runtime-context'

import type { OrcadRemoteContext } from '../install/orcad-remote-context'
import type { OrcadDeployOptions } from '../install/orcad-remote-deploy'
import type { OrcadUpdateForce } from '../activation/orcad-update-plan'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { ORCAD_ACTIVATION_POLICY_REFUSED_CODE } from '../activation/orcad-installed-activation'
import {
  pruneManagedOrcadVersions,
  pruneSupersededOrcadCandidates
} from './orcad-managed-version-gc'

import { deployOrcadForHost } from './orcad-bun-deploy'
import { clearOrcadUpdateFailedThisLaunch } from './orcad-managed-update-failure-memory'
import {
  admitConfirmedIncumbent,
  admitOrcadRecordForIntent,
  managedOrcadUpdateForce
} from './orcad-managed-update-decision'
import { collectManagedTerminalCensus } from './orcad-terminal-census-client'
import { updateTerminalCounts } from '../activation/orcad-fenced-stop'
import { refreshMaintainedOrcadPairing } from './orcad-maintenance-pairing-refresh'
import type { LifecycleArgs } from './orcad-managed-lifecycle'
import { withManagedOrcadLifecycle, followLaunchedServerPort } from './orcad-managed-lifecycle'

export async function updateManagedOrcadEnvironment(
  userDataPath: string,
  args: LifecycleArgs & {
    force?: boolean
    pastLiveTerminals?: OrcadManagedPastLiveTerminals
    endInProcessTerminals?: boolean
    offer?: OrcadManagedUpdateOffer
    invalidateTransport?: (id: string) => Promise<void> | void
  }
): Promise<OrcadManagedDeployResult> {
  const { pastLiveTerminals, offer } = args
  // Update anyway keeps Update's version admission even if a caller also passed force.
  const intent = args.force && !pastLiveTerminals ? 'force' : 'update'
  const run = withManagedOrcadLifecycle(userDataPath, args.selector, async (managed) => {
    const checkConnection = offer
      ? () =>
          assertManagedOrcadConnected(
            managed.environment.id,
            offer.sshTargetId,
            offer.disconnectRevision
          )
      : undefined
    if (offer) {
      const { environment, deployment } = managed
      assertManagedOrcadSshOffer(deployment, offer)
      checkConnection?.()
      const pairingChanged =
        offer.pairingRevision !== (environment.pairingRevision ?? environment.createdAt)
      const repair = currentOrcadUpdateTransportRepair(
        userDataPath,
        environment.id,
        deployment,
        offer.repairVersion
      )
      const matchesOriginalOffer = repair?.offerId === offer.offerId
      if (offer.repairVersion || pairingChanged || matchesOriginalOffer) {
        if (args.invalidateTransport && repair && (offer.repairVersion || matchesOriginalOffer)) {
          const result = await resumeOrcadUpdateTransportRepair(
            userDataPath,
            managed,
            repair,
            args.invalidateTransport,
            checkConnection,
            args.signal
          )
          clearOrcadUpdateFailedThisLaunch({ kind: 'ssh', id: deployment.sshTargetId })
          return result
        }
        throw new Error('The server changed. Check for updates again.')
      }
    }
    const admitIntent = admitOrcadRecordForIntent(intent, getAppEnvironment().getVersion())
    // Checked under the host fence: another desktop may have activated a build since the confirm.
    const admitRecord: NonNullable<OrcadDeployOptions['admitRecord']> = pastLiveTerminals
      ? admitConfirmedIncumbent(admitIntent, pastLiveTerminals.incumbentVersion)
      : admitIntent
    // A confirmed uncounted census needs full force, which still requires proof no daemon is running.
    const force = managedOrcadUpdateForce(args)
    const result = await runManagedOrcadUpdate(
      userDataPath,
      managed,
      await resolveLinkedOrcadContext(managed.environment, managed.deployment, args.signal),
      {
        signal: args.signal,
        force,
        admitRecord,
        checkConnection,
        invalidateTransport: args.invalidateTransport,
        offerId: offer?.offerId,
        assessChatRestart: !args.endInProcessTerminals || !!pastLiveTerminals
      }
    )
    // A completed manual update clears automatic failure suppression; deferred attempts do not.
    if (result.outcome !== 'deferred') {
      clearOrcadUpdateFailedThisLaunch({ kind: 'ssh', id: managed.deployment.sshTargetId })
    }
    return result
  })
  return observeManagedUpdatePromise(run, args.signal, (p) =>
    track('remote_server_update_result', p)
  )
}

export async function runManagedOrcadUpdate(
  userDataPath: string,
  { environment, deployment }: Awaited<ReturnType<typeof requireManagedOrcadEnvironment>>,
  context: OrcadRemoteContext,
  args: {
    checkConnection?: () => void
    invalidateTransport?: (id: string) => Promise<void> | void
    offerId?: string
    assessChatRestart?: boolean
    force?: OrcadUpdateForce
    signal?: AbortSignal
    localOrcadDir?: string
    admitRecord?: OrcadDeployOptions['admitRecord']
  }
): Promise<OrcadManagedDeployResult> {
  const { signal } = args
  const disconnectRevision = managedOrcadDisconnectRevision(environment.id, deployment.sshTargetId)
  // Windows can idle out a loopback WSL distro mid-upload; keep it running for this update.
  const hold = await holdWslForSshUpgrade(context, signal)
  try {
    signal?.throwIfAborted()
    const { countFirst, ...recount } = updateTerminalCounts((options) =>
      collectManagedTerminalCensus(userDataPath, environment, context.activationRecord, undefined, {
        ...options,
        assessChatRestart: args.assessChatRestart && options.closeAdmissionForMs !== 0
      })
    )
    args.checkConnection?.()
    const census = await countFirst()
    const localOrcadDir =
      args.localOrcadDir ?? (await materializeOrcadArtifact(context.serverTarget, { signal }))
    args.checkConnection?.()
    const slot = managedOrcadSlot(context, deployment.remotePort, signal)
    const recordRepair = (version: string): void => {
      if (args.invalidateTransport) {
        recordOrcadUpdateTransportRepair(userDataPath, environment.id, {
          sshTargetId: deployment.sshTargetId,
          sshTargetGeneration: deployment.sshTargetGeneration,
          offerId: args.offerId,
          disconnectRevision,
          version
        })
      }
    }
    const { result, localOrcadDir: deployedDir } = await deployOrcadForHost({
      ...slot,
      localOrcadDir,
      target: context.serverTarget,
      census,
      ...recount,
      beforeIncumbentStop: () => {
        try {
          args.checkConnection?.()
        } catch (error) {
          throw new OrcadStopDispatchRefusedError(errorMessage(error))
        }
      },
      beforeCandidateLaunch: args.checkConnection,
      beforeActivationPublish: recordRepair,
      censusRecord: context.activationRecord,
      force: args.force,
      appVersion: getAppEnvironment().getVersion(),
      ...(args.admitRecord ? { admitRecord: args.admitRecord } : {})
    })
    if (result.outcome === 'installed-not-activated') {
      const deferral = {
        outcome: 'deferred' as const,
        candidateVersion: result.fullVersion,
        code: result.code,
        reason: result.reason,
        ...(result.firstBlockingChatTitle
          ? { firstBlockingChatTitle: result.firstBlockingChatTitle }
          : {}),
        ...(result.liveTerminals !== undefined ? { liveTerminals: result.liveTerminals } : {}),
        // Force may override policy deferrals, including a newer host build.
        forceable:
          isForceableOrcadDeferral(result) || result.code === ORCAD_ACTIVATION_POLICY_REFUSED_CODE
      }
      // Policy refusal is final for this host, not a transient update to retry.
      if (result.code !== ORCAD_ACTIVATION_POLICY_REFUSED_CODE) {
        recordManagedOrcadUpdateDeferral(environment.id, deferral, context.activationRecord)
      }
      await pruneSupersededOrcadCandidates(slot, context.serverTarget, result.fullVersion)
      return deferral
    }
    clearManagedOrcadUpdateDeferral(environment.id)
    const alreadyActive = result.outcome === 'already-active'
    const managed = { environmentId: environment.id, hostLabel: context.target.label }
    args.checkConnection?.()
    const started =
      alreadyActive &&
      (await wakeAlreadyActiveOrcad(
        {
          ...slot,
          beforeLaunchDispatch: () => {
            args.checkConnection?.()
            recordRepair(result.fullVersion)
          }
        },
        managed
      ))
    const readiness = await probeManagedOrcadReadiness(
      context,
      deployedDir,
      result.fullVersion,
      signal
    )
    await pruneManagedOrcadVersions({
      slot,
      serverTarget: context.serverTarget,
      activeVersion: result.fullVersion,
      readiness
    })
    let updated = await refreshMaintainedOrcadPairing(userDataPath, environment.id, readiness)
    args.checkConnection?.()
    const repairDeployment = getOrcadSshDeployment(updated)
    const repair =
      repairDeployment &&
      currentOrcadUpdateTransportRepair(
        userDataPath,
        environment.id,
        repairDeployment,
        result.fullVersion
      )
    let forwardingRepairPending: string | undefined
    if (args.invalidateTransport && repairDeployment && repair) {
      forwardingRepairPending = await repairOrcadUpdateTransport(
        userDataPath,
        environment.id,
        repairDeployment,
        repair,
        args.invalidateTransport,
        args.checkConnection
      )
      updated = await resolveEnvironment(userDataPath, environment.id)
      const { active } = await readOrcadActivationRecord(slot)
      args.checkConnection?.()
      if (active !== result.fullVersion) {
        throw new Error('The server changed. Check for updates again.')
      }
      if (forwardingRepairPending === undefined) {
        finishOrcadUpdateTransportRepair(userDataPath, environment.id, repair)
      }
    } else if (!args.invalidateTransport && (started || !alreadyActive)) {
      await followLaunchedServerPort(userDataPath, environment.id)
    }
    return {
      outcome: result.outcome === 'already-active' ? 'already-current' : 'updated',
      environment: redactRuntimeEnvironment(updated),
      activeVersion: result.fullVersion,
      forwardingRepairPending
    }
  } finally {
    hold?.release()
  }
}
