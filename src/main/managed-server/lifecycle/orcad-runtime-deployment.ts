// Target claims preserve environment identity so interrupted deploys resume the same registration.
import { orcadRecoveryRefusalError } from '../activation/orcad-launch-blocked'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { randomUUID } from 'node:crypto'
import { assertRuntimeEnvironmentNotReconciling } from '../../../shared/remote-runtime/host-catalog/runtime-environment-reconciliation-record'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { addManagedOrcadEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import {
  getOrcadSshDeployment,
  redactRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  ORCAD_MANAGED_REMOTE_PORT,
  type OrcadManagedDeferral,
  type OrcadManagedDeployResult
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { getManagedOrcadFenceEnvironmentId } from '../../../shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import { runTargetLifecycle } from '../../ssh/targets/ssh-target-lifecycle-queue'
import { materializeOrcadArtifact } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import {
  closeOrcadManagedTunnel,
  ensureOrcadManagedTunnel,
  startOrcadManagedTunnel
} from './orcad-managed-tunnel'
import { recoverInterruptedOrcadActivation } from '../activation/orcad-activation-recovery'
import {
  createOrcadConnectStateReader,
  ORCAD_CONNECT_STATE_READ,
  orcadConnectStateHints
} from '../activation/orcad-connect-state-snapshot'
import { wakeAlreadyActiveOrcad } from './orcad-already-active-wake'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { resolveOrcadRemoteContext, type OrcadRemoteContext } from '../install/orcad-remote-context'
import { holdWslForSshUpgrade } from '../../wsl/execution/wsl-ssh-upgrade-hold'
import {
  adoptRunningOrcadVersion,
  type OrcadRunningAdoption
} from '../activation/orcad-running-version-adoption'
import { readLocalFullVersion } from '../install/remote-versioned-install'

import { ORCAD_ACTIVATION_POLICY_REFUSED_CODE } from '../activation/orcad-installed-activation'
import type { OrcadDeployOptions } from '../install/orcad-remote-deploy'
import { deployOrcadForHost } from './orcad-bun-deploy'
import { pruneManagedOrcadVersions } from './orcad-managed-version-gc'
import { tunneledOrcadPairingCode } from './orcad-tunneled-pairing'
import { resolveOrcadMigrationFence } from '../../ssh/migration-source/orcad-migration-source-fence'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { findNamesakeBeforeDeploy } from './orcad-deploy-namesake'
import { releaseClaimIfStoreRefused } from './orcad-deploy-claim-release'
import { deployedOrcadTunnelChecks } from './orcad-managed-tunnel-identity'
import { finishManagedOrcadRouteMove } from './orcad-managed-route-move'
import {
  isForceableOrcadDeferral,
  managedOrcadDeployPolicy,
  managedOrcadSlot,
  probeManagedOrcadReadiness,
  requireManagedOrcadInfrastructure
} from './orcad-managed-runtime-context'

export async function createManagedOrcadEnvironment(
  userDataPath: string,
  args: {
    name: string
    sshTargetId: string
    force?: boolean
    signal?: AbortSignal
    migration?: boolean
  }
): Promise<OrcadManagedDeployResult> {
  return runTargetLifecycle(args.sshTargetId, async () => {
    const { connectionManager, targetStore, claims } = requireManagedOrcadInfrastructure()
    const environmentId =
      getManagedOrcadFenceEnvironmentId(targetStore.getTarget(args.sshTargetId)) ?? randomUUID()
    // Duplicate/name checks before an add: a crash-zeroed list (#18766) must read as empty here.
    const environments = await listEnvironments(userDataPath, { recoverBlankStore: true })
    const registered = environments.find((entry) => entry.id === environmentId)
    if (registered) {
      assertRuntimeEnvironmentNotReconciling(registered)
      if (getOrcadSshDeployment(registered)?.sshTargetId !== args.sshTargetId) {
        throw new Error('The SSH target is owned by a server that is not deployed on it.')
      }
    }
    const moveSavedServer = !args.migration
    const namesake = findNamesakeBeforeDeploy(environments, {
      name: args.name,
      environmentId,
      moveSavedServer
    })
    if (namesake) {
      throw new Error(`A server named "${namesake.name}" already exists.`)
    }
    const current = targetStore.getTarget(args.sshTargetId)
    if (args.migration) {
      assertMigrationFence(userDataPath, current, environmentId, args.name)
    }
    const claimed = claims.claim(args.sshTargetId, environmentId, {
      ...(args.migration ? {} : { deployName: args.name }),
      ownerRecorded:
        Boolean(args.migration) || Boolean(current?.orcadProvisioning) || Boolean(registered)
    })
    await claims.flush(args.signal)
    const targetGeneration = claimed.generation
    if (targetGeneration === undefined) {
      throw new Error('The SSH registration for this host’s Orca server has no durable generation.')
    }
    if (registered && getOrcadSshDeployment(registered)?.sshTargetGeneration !== targetGeneration) {
      throw new Error('The saved Orca server for this host has a stale SSH target generation.')
    }
    let environmentRegistered = false
    let wslHold: Awaited<ReturnType<typeof holdWslForSshUpgrade>> = null
    try {
      const connection = await connectionManager.connect(claimed)
      const connectState = createOrcadConnectStateReader(ORCAD_CONNECT_STATE_READ)
      let context = await resolveOrcadRemoteContext(claimed, connection, args.signal, undefined, {
        readActivationRecord: connectState.readActivationRecord
      })
      const snapshot = connectState.snapshot()
      const hints = orcadConnectStateHints(snapshot, context.activationRecord)
      const slot = managedOrcadSlot(context, ORCAD_MANAGED_REMOTE_PORT, args.signal)
      const recovery = await recoverInterruptedOrcadActivation(slot, snapshot ?? undefined)
      if (recovery.outcome === 'pending' || recovery.outcome === 'refused') {
        // A guard refusal keeps its verdict, so a lasting one ends the retry ladder.
        throw orcadRecoveryRefusalError(recovery)
      }
      if (recovery.outcome === 'recovered') {
        context = { ...context, activationRecord: await readOrcadActivationRecord(slot) }
      }
      if (registered) {
        environmentRegistered = true
        const current = await ensureOrcadManagedTunnel(userDataPath, registered.id)
        const activeVersion = context.activationRecord.active
        if (!activeVersion) {
          throw new Error('This host’s Orca server has no active runtime version.')
        }
        return {
          outcome: 'already-current',
          environment: redactRuntimeEnvironment(current),
          activeVersion
        }
      }
      const localOrcadDir = await materializeOrcadArtifact(context.serverTarget, {
        signal: args.signal
      })
      // Adopt before upload: only the paired incumbent can count terminals; redeploy would defer.
      const localVersion = await readLocalFullVersion(localOrcadDir)
      const adopted = args.force
        ? null
        : await adoptRunningOrcadVersion(slot, context.activationRecord, localVersion)
      const { active } = context.activationRecord
      if (!adopted && !args.force && active && active !== localVersion) {
        // Wake may observe a peer's changed record; census admission must use that same record.
        context = { ...context, activationRecord: await readOrcadActivationRecord(slot) }
      }
      if (!adopted) {
        // Windows can idle out a loopback WSL distro mid-upload; keep it running until version GC ends.
        wslHold = await holdWslForSshUpgrade(context, args.signal)
      }
      const serving: DeployedOrcad | OrcadManagedDeferral =
        adopted ??
        (await deployOwnOrcad(context, { ...slot, conn: connection }, localOrcadDir, {
          ...args,
          ...hints.deployPreRead(context.activationRecord)
        }))
      if ('outcome' in serving) {
        return serving
      }
      // Read the bound port: the preferred port may belong to another host process.
      const tunnel = deployedOrcadTunnelChecks(serving.readiness, serving.reprobe)
      // Version GC needs only the activated slot, so it runs while the tunnel logs in and pairs.
      const pruning = serving.prune?.()
      const localPort = await startOrcadManagedTunnel(
        environmentId,
        claimed,
        connection,
        tunnel.remotePort,
        { ...tunnel, preferredPort: ORCAD_MANAGED_REMOTE_PORT }
      ).finally(() => pruning)
      const environment = await addManagedOrcadEnvironment(userDataPath, {
        id: environmentId,
        name: args.name,
        pairingCode: tunneledOrcadPairingCode(tunnel.readiness(), localPort),
        orcadDeployment: {
          sshTargetId: claimed.id,
          sshTargetGeneration: targetGeneration,
          localPort,
          remotePort: ORCAD_MANAGED_REMOTE_PORT
        },
        moveSavedServer
      }).catch(async (error: unknown) => {
        if (moveSavedServer) {
          await releaseClaimIfStoreRefused(claims, error, {
            targetId: claimed.id,
            environmentId,
            signal: args.signal
          })
        }
        throw error
      })
      const outcome = serving.created ? 'created' : 'already-current'
      if (environment.id !== environmentId) {
        const moved = await finishManagedOrcadRouteMove(userDataPath, {
          environmentId: environment.id,
          target: claimed,
          provisionalEnvironmentId: environmentId,
          signal: args.signal
        })
        return {
          outcome,
          environment: redactRuntimeEnvironment(moved),
          activeVersion: serving.version
        }
      }
      environmentRegistered = true
      return {
        outcome,
        environment: redactRuntimeEnvironment(environment),
        activeVersion: serving.version
      }
    } finally {
      wslHold?.release()
      if (!environmentRegistered) {
        await closeOrcadManagedTunnel(environmentId).catch(() => undefined)
      }
    }
  })
}

type DeployedOrcad = OrcadRunningAdoption & {
  created?: true
  /** Collects older versions now that this one serves; it never throws. */
  prune?: () => Promise<boolean>
}

async function deployOwnOrcad(
  context: OrcadRemoteContext<SshTarget>,
  slot: ReturnType<typeof managedOrcadSlot>,
  localOrcadDir: string,
  args: Pick<OrcadDeployOptions, 'force' | 'signal' | 'preRead'>
): Promise<DeployedOrcad | OrcadManagedDeferral> {
  const appVersion = getAppEnvironment().getVersion()
  const { result: deployResult, localOrcadDir: deployedDir } = await deployOrcadForHost({
    ...slot,
    localOrcadDir,
    target: context.serverTarget,
    ...managedOrcadDeployPolicy(context, appVersion, args.force ? 'force' : 'connect'),
    force: args.force,
    preRead: args.preRead,
    appVersion
  })
  if (deployResult.outcome === 'installed-not-activated') {
    return {
      outcome: 'deferred',
      candidateVersion: deployResult.fullVersion,
      code: deployResult.code,
      reason: deployResult.reason,
      ...(deployResult.liveTerminals !== undefined
        ? { liveTerminals: deployResult.liveTerminals }
        : {}),
      forceable:
        isForceableOrcadDeferral(deployResult) ||
        deployResult.code === ORCAD_ACTIVATION_POLICY_REFUSED_CODE
    }
  }
  if (deployResult.outcome === 'already-active') {
    await wakeAlreadyActiveOrcad(slot)
  }
  const reprobe = () =>
    probeManagedOrcadReadiness(context, deployedDir, deployResult.fullVersion, args.signal)
  const readiness = await reprobe()
  return {
    version: deployResult.fullVersion,
    readiness,
    reprobe,
    prune: () =>
      pruneManagedOrcadVersions({
        slot,
        serverTarget: context.serverTarget,
        activeVersion: deployResult.fullVersion,
        readiness
      }),
    ...(deployResult.outcome === 'already-active' ? {} : { created: true as const })
  }
}

function assertMigrationFence(
  userDataPath: string,
  target: SshTarget | undefined,
  environmentId: string,
  name: string
): void {
  const fence = target ? resolveOrcadMigrationFence(userDataPath, target) : null
  if (
    fence?.state !== 'fenced' ||
    fence.cutover.destinationEnvironmentId !== environmentId ||
    fence.cutover.destinationName !== name
  ) {
    throw new Error('orcad_migration_fence_required')
  }
}
