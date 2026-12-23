import {
  assertManagedOrcadConnected,
  managedOrcadDisconnectRevision
} from './orcad-managed-update-disconnect'
import { shouldOfferOrcadUpdateTransportRepair } from './orcad-update-transport-repair'
import type { OrcadManagedRuntimeStatus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { runTargetLifecycle } from '../../ipc/ssh/ssh-target-lifecycle-queue'
import type { OrcadActivationTransaction } from '../activation/orcad-activation-transaction'
import { readOrcadActivationTransaction } from '../activation/orcad-activation-transaction-store'
import {
  requireManagedOrcadEnvironment,
  resolveLinkedOrcadContext
} from './orcad-managed-runtime-context'
import { currentManagedOrcadUpdateDeferral } from './orcad-managed-update-deferrals'
import { findIncompleteManagedOrcadMigration } from './orcad-managed-migration-status'
import { collectManagedTerminalCensus } from './orcad-terminal-census-client'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { bundledManagedOrcadVersion } from './orcad-managed-auto-update'
import { availableManagedOrcadUpdate } from './orcad-managed-update-decision'

/** Read host records without repairing them. */
export async function getManagedOrcadRuntimeStatus(
  userDataPath: string,
  selector: string,
  signal?: AbortSignal,
  options: { terminalCensus?: boolean } = {}
): Promise<OrcadManagedRuntimeStatus> {
  const { environment, deployment } = await requireManagedOrcadEnvironment(userDataPath, selector)
  const { status, record, serverTarget, disconnectRevision } = await runTargetLifecycle(
    deployment.sshTargetId,
    async () => {
      const disconnectRevision = managedOrcadDisconnectRevision(
        environment.id,
        deployment.sshTargetId
      )
      if (options.terminalCensus === false) {
        assertManagedOrcadConnected(environment.id, deployment.sshTargetId)
      }
      const context = await resolveLinkedOrcadContext(environment, deployment, signal)
      const record = context.activationRecord
      const transaction = await readOrcadActivationTransaction({
        conn: context.connection,
        host: context.host,
        remoteHome: context.remoteHome,
        signal
      })
      const status: OrcadManagedRuntimeStatus = {
        environmentId: environment.id,
        sshTargetId: context.target.id,
        activeVersion: record.active,
        activeAppVersion: record.active ? (record.activeAppVersion ?? null) : null,
        previousVersion: record.previous,
        activatedAt: record.activatedAt,
        rollbackAvailable: Boolean(record.previous && record.snapshot),
        recovery: transaction ? managedRecoveryStatus(transaction) : null,
        terminals:
          options.terminalCensus === false
            ? UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
            : await collectManagedTerminalCensus(userDataPath, environment, record),
        migration: migrationStatus(userDataPath, environment.id),
        deferredUpdate: currentManagedOrcadUpdateDeferral(environment.id, record)
      }
      return { status, record, serverTarget: context.serverTarget, disconnectRevision }
    }
  )
  // Outside the host queue: hashing the local template must not hold up host actions.
  // A local template fault hides only the offer, never the host's status.
  const candidateVersion = await bundledManagedOrcadVersion(serverTarget).catch(() => null)
  const availableUpdate = availableManagedOrcadUpdate({
    record,
    candidateVersion,
    appVersion: getAppEnvironment().getVersion(),
    deferredCandidateVersion: status.deferredUpdate?.candidateVersion ?? null
  })
  const offersRepair =
    record.active === candidateVersion &&
    shouldOfferOrcadUpdateTransportRepair(userDataPath, environment.id)
  return {
    ...status,
    availableUpdate: offersRepair ? candidateVersion : availableUpdate,
    ...(candidateVersion && (availableUpdate || status.deferredUpdate || offersRepair)
      ? {
          updateOffer: {
            sshTargetId: status.sshTargetId,
            disconnectRevision,
            sshTargetGeneration: deployment.sshTargetGeneration,
            pairingRevision: environment.pairingRevision ?? environment.createdAt,
            bundledVersion: candidateVersion,
            incumbentVersion: record.active
          }
        }
      : {})
  }
}

function managedRecoveryStatus(
  transaction: OrcadActivationTransaction
): NonNullable<OrcadManagedRuntimeStatus['recovery']> {
  switch (transaction.operation) {
    case 'activate':
      return {
        operation: transaction.operation,
        phase: transaction.phase,
        version: transaction.candidateVersion,
        startedAt: transaction.startedAt
      }
    case 'rollback':
      return {
        operation: transaction.operation,
        phase: transaction.phase,
        version: transaction.targetVersion,
        startedAt: transaction.startedAt
      }
    case 'decommission':
      return {
        operation: transaction.operation,
        phase: transaction.phase,
        version: transaction.activeVersion,
        startedAt: transaction.startedAt
      }
  }
}

function migrationStatus(
  userDataPath: string,
  environmentId: string
): OrcadManagedRuntimeStatus['migration'] {
  const migration = findIncompleteManagedOrcadMigration(userDataPath, environmentId)
  return migration
    ? { migrationId: migration.migrationId, phase: migration.phase, startedAt: migration.startedAt }
    : null
}
