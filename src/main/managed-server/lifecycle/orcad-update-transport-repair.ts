import {
  redactRuntimeEnvironment,
  type KnownRuntimeEnvironment,
  type OrcadSshDeploymentLink
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { errorMessage } from '#shared/errors/error-message'
import type { OrcadManagedDeployResult } from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { readOrcadActivationTransaction } from '../activation/orcad-activation-transaction-store'
import { managedOrcadSlot, resolveLinkedOrcadContext } from './orcad-managed-runtime-context'
import { managedOrcadDisconnectRevision } from './orcad-managed-update-disconnect'
import { rebuildOrcadManagedTunnel } from './orcad-managed-tunnel'

type SshBinding = Pick<OrcadSshDeploymentLink, 'sshTargetId' | 'sshTargetGeneration'>
type Repair = SshBinding & {
  version: string
  disconnectRevision: string
  offerId?: string
  clientsRetired?: boolean
}
export type OrcadUpdateTransportInvalidation = (
  id: string,
  progress?: { clientsRetired?: boolean; markClientsRetired: () => void }
) => Promise<void> | void
const repairs = new Map<string, Repair>()
const key = (path: string, id: string) => JSON.stringify([path, id])

export function prepareOrcadRepairMarker(
  path: string,
  id: string,
  { sshTargetId, sshTargetGeneration }: SshBinding,
  disconnectRevision: string,
  offerId?: string
): (version: string) => void {
  return (version) => {
    repairs.set(key(path, id), {
      sshTargetId,
      sshTargetGeneration,
      disconnectRevision,
      offerId,
      version
    })
  }
}

export function currentOrcadUpdateTransportRepair(
  path: string,
  id: string,
  deployment: SshBinding,
  version?: string | null
) {
  const repair = repairs.get(key(path, id))
  return repair &&
    (version === undefined || repair.version === version) &&
    repair.sshTargetId === deployment.sshTargetId &&
    repair.sshTargetGeneration === deployment.sshTargetGeneration &&
    repair.disconnectRevision === managedOrcadDisconnectRevision(id, deployment.sshTargetId)
    ? repair
    : undefined
}

export function finishOrcadUpdateTransportRepair(path: string, id: string, repair: Repair): void {
  if (repairs.get(key(path, id)) === repair) {
    repairs.delete(key(path, id))
  }
}

async function repairOrcadUpdateTransport(
  path: string,
  id: string,
  deployment: SshBinding,
  repair: Repair,
  invalidateTransport: OrcadUpdateTransportInvalidation,
  checkConnection?: () => void,
  signal?: AbortSignal
): Promise<string | undefined> {
  const stillPending = () =>
    currentOrcadUpdateTransportRepair(path, id, deployment, repair.version) === repair
  const assertPending = () => {
    signal?.throwIfAborted()
    checkConnection?.()
    if (!stillPending()) {
      throw new Error('The server changed. Check for updates again.')
    }
  }
  let forwardingFailure: string | undefined
  try {
    await rebuildOrcadManagedTunnel(path, id, { check: assertPending })
  } catch (error) {
    assertPending()
    forwardingFailure = errorMessage(error)
  } finally {
    if (!signal?.aborted && stillPending()) {
      try {
        await invalidateTransport(id, {
          clientsRetired: repair.clientsRetired,
          markClientsRetired: () => {
            repair.clientsRetired = true
          }
        })
      } catch (error) {
        forwardingFailure ??= errorMessage(error)
      }
    }
  }
  assertPending()
  if (forwardingFailure !== undefined) {
    return `The server was running Orca ${repair.version}. Desktop forwarding still needs repair: ${forwardingFailure}`
  }
  return undefined
}

export async function resumeOrcadUpdateTransportRepair(
  path: string,
  {
    environment,
    deployment
  }: { environment: KnownRuntimeEnvironment; deployment: OrcadSshDeploymentLink },
  repair: Repair,
  invalidateTransport: OrcadUpdateTransportInvalidation,
  checkConnection?: () => void,
  signal?: AbortSignal
): Promise<OrcadManagedDeployResult> {
  const context = await resolveLinkedOrcadContext(environment, deployment, signal)
  const slot = managedOrcadSlot(context, deployment.remotePort, signal)
  const before = await readOrcadActivationRecord(slot)
  checkConnection?.()
  if (before.active !== repair.version) {
    const transaction = await readOrcadActivationTransaction(slot)
    checkConnection?.()
    if (
      transaction?.operation === 'activate' &&
      transaction.phase === 'candidate-ready' &&
      transaction.candidateVersion === repair.version
    ) {
      throw new Error(
        'The update is still activating. If it was interrupted, use Recover on the server and then check for updates again.'
      )
    }
    throw new Error('The server changed. Check for updates again.')
  }
  const completed = await completeOrcadUpdateTransportRepair(
    path,
    environment.id,
    deployment,
    repair,
    slot,
    invalidateTransport,
    checkConnection
  )
  return {
    outcome: 'already-current',
    environment: redactRuntimeEnvironment(completed.environment),
    activeVersion: repair.version,
    forwardingRepairPending: completed.forwardingRepairPending
  }
}

export async function completeOrcadUpdateTransportRepair(
  path: string,
  id: string,
  deployment: SshBinding,
  repair: Repair,
  slot: Parameters<typeof readOrcadActivationRecord>[0],
  invalidateTransport: OrcadUpdateTransportInvalidation,
  checkConnection?: () => void
): Promise<{ environment: KnownRuntimeEnvironment; forwardingRepairPending?: string }> {
  const forwardingRepairPending = await repairOrcadUpdateTransport(
    path,
    id,
    deployment,
    repair,
    invalidateTransport,
    checkConnection,
    slot.signal
  )
  const environment = await resolveEnvironment(path, id)
  await confirmOrcadRepairActiveBuild(
    slot,
    repair.version,
    checkConnection,
    forwardingRepairPending
  )
  if (forwardingRepairPending === undefined) {
    finishOrcadUpdateTransportRepair(path, id, repair)
  }
  return { environment, forwardingRepairPending }
}

export function describeSkippedOrcadRepair(
  id: string,
  targetId: string,
  disconnectRevision: string,
  version: string
): string | undefined {
  return disconnectRevision === managedOrcadDisconnectRevision(id, targetId)
    ? undefined
    : `The server was running Orca ${version}. Desktop forwarding was skipped after Disconnect. Connect to the server to restore it.`
}

async function confirmOrcadRepairActiveBuild(
  slot: Parameters<typeof readOrcadActivationRecord>[0],
  version: string,
  checkConnection?: () => void,
  forwardingRepairPending?: string
): Promise<void> {
  const { active } = await readOrcadActivationRecord(slot).catch((error: unknown) => {
    if (forwardingRepairPending === undefined || slot.signal?.aborted) {
      throw error
    }
    throw new Error(
      `${forwardingRepairPending} Could not confirm the current build: ${errorMessage(error)}`,
      { cause: error }
    )
  })
  checkConnection?.()
  if (active !== version) {
    throw new Error('The server changed. Check for updates again.')
  }
}
