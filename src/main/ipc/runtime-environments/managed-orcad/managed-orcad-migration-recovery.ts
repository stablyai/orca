import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  getOrcadSshDeployment,
  getPreferredPairingOffer
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import {
  hasPendingInitialOrcadMigrationForTarget,
  hasPendingMovedOrcadAutomationsForTarget
} from '../../../persistence/migrating-orcad-catalog/cutover-journals/orcad-migration-cutover-journal'
import {
  enableMovedOrcadAutomationsForTarget,
  enableRemoteOrcadAutomation
} from '../../../persistence/migrating-orcad-catalog/retained-source/orcad-migration-moved-automations'
import type { OrcadManagedServing } from '../../../managed-server/lifecycle/orcad-managed-serving'

export type ManagedOrcadMigrationRecoveryHost = {
  hasLegacyRelayBridgedLeases: (targetId: string) => boolean
  isLegacyRelayBridgeRunning: (targetId: string) => boolean
  startLegacyRelayBridge: (targetId: string) => Promise<void>
  isConnectInFlight: (targetId: string) => boolean
  isTransportConnected: (targetId: string) => boolean
  connectAutomatic: (targetId: string) => Promise<unknown>
  publishAutomationsLeftDisabled: (targetId: string, environmentId: string, count: number) => void
}

let recoveryHost: ManagedOrcadMigrationRecoveryHost | null = null

export function installManagedOrcadMigrationRecoveryHost(
  host: ManagedOrcadMigrationRecoveryHost | null
): void {
  recoveryHost = host
}

const pendingBridgeRestores = new Map<string, Promise<void>>()
const pendingMigrationResumes = new Map<string, Promise<void>>()
const pendingAutomationRetries = new Map<string, Promise<void>>()

/**
 * After a managed-orcad tunnel comes up, reconcile leftover SSH-era state without blocking healthy
 * runtime RPCs or re-dialing clean completed migrations (#71865):
 * 1. Surviving legacy relay leases / pending stops: start the bridge once per transport.
 * 2. Interrupted initial migration (`source-fenced` / `destination-staged`): resume via SSH connect.
 * 3. Deferred moved-automation enables (`automationsToEnableOnServer`): retry once serving is verified.
 */
export function restoreManagedHostLegacyMigrationState(
  userDataPath: string,
  environment: KnownRuntimeEnvironment,
  serving?: OrcadManagedServing
): void {
  const targetId = getOrcadSshDeployment(environment)?.sshTargetId
  if (!targetId) {
    return
  }
  if (
    recoveryHost?.hasLegacyRelayBridgedLeases(targetId) &&
    !recoveryHost.isLegacyRelayBridgeRunning(targetId)
  ) {
    scheduleOnce(pendingBridgeRestores, targetId, () => restoreLegacyRelayBridge(targetId))
  }
  if (hasPendingInitialOrcadMigrationForTarget(userDataPath, targetId)) {
    scheduleOnce(pendingMigrationResumes, targetId, () => resumePendingMigration(targetId))
  }
  if (
    (serving?.state === 'serving' || serving?.state === 'started') &&
    hasPendingMovedOrcadAutomationsForTarget(userDataPath, targetId)
  ) {
    scheduleOnce(pendingAutomationRetries, targetId, () =>
      retryMovedAutomations(userDataPath, targetId, environment)
    )
  }
}

function scheduleOnce(
  inFlight: Map<string, Promise<void>>,
  targetId: string,
  run: () => Promise<void>
): void {
  if (inFlight.has(targetId)) {
    return
  }
  const promise = run().finally(() => {
    if (inFlight.get(targetId) === promise) {
      inFlight.delete(targetId)
    }
  })
  inFlight.set(targetId, promise)
}

async function restoreLegacyRelayBridge(targetId: string): Promise<void> {
  const host = recoveryHost
  if (!host || host.isLegacyRelayBridgeRunning(targetId) || host.isConnectInFlight(targetId)) {
    return
  }
  try {
    if (host.isTransportConnected(targetId)) {
      await host.startLegacyRelayBridge(targetId)
      return
    }
    await host.connectAutomatic(targetId)
  } catch (error) {
    console.warn(`[ssh] Could not restore legacy relay bridge for ${targetId}:`, error)
  }
}

async function resumePendingMigration(targetId: string): Promise<void> {
  const host = recoveryHost
  if (!host || host.isConnectInFlight(targetId)) {
    return
  }
  try {
    await host.connectAutomatic(targetId)
  } catch (error) {
    console.warn(`[ssh] Could not resume pending migration for ${targetId}:`, error)
  }
}

async function retryMovedAutomations(
  userDataPath: string,
  targetId: string,
  environment: KnownRuntimeEnvironment
): Promise<void> {
  try {
    const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
    const options = environment.runtimeId ? { expectedRuntimeId: environment.runtimeId } : {}
    const leftDisabled = await enableMovedOrcadAutomationsForTarget(
      userDataPath,
      targetId,
      (automation) => enableRemoteOrcadAutomation(pairingCode, automation, options)
    )
    if (leftDisabled > 0) {
      recoveryHost?.publishAutomationsLeftDisabled(targetId, environment.id, leftDisabled)
    }
  } catch (error) {
    console.warn(`[ssh] Could not retry moved automations for ${targetId}:`, error)
  }
}
