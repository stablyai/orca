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
type Repair = SshBinding & { version: string; disconnectRevision: string; offerId?: string }
const repairs = new Map<string, Repair>()
const key = (path: string, id: string) => JSON.stringify([path, id])

export function recordOrcadUpdateTransportRepair(path: string, id: string, repair: Repair): void {
  repairs.set(key(path, id), repair)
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

export async function repairOrcadUpdateTransport(
  path: string,
  id: string,
  deployment: SshBinding,
  repair: Repair,
  invalidateTransport: (id: string) => Promise<void> | void,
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
        await invalidateTransport(id)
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
  invalidateTransport: (id: string) => Promise<void> | void,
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
  const forwardingRepairPending = await repairOrcadUpdateTransport(
    path,
    environment.id,
    deployment,
    repair,
    invalidateTransport,
    checkConnection,
    signal
  )
  const updated = await resolveEnvironment(path, environment.id)
  await confirmOrcadRepairActiveBuild(
    slot,
    repair.version,
    checkConnection,
    forwardingRepairPending
  )
  if (forwardingRepairPending === undefined) {
    finishOrcadUpdateTransportRepair(path, environment.id, repair)
  }
  return {
    outcome: 'already-current',
    environment: redactRuntimeEnvironment(updated),
    activeVersion: repair.version,
    forwardingRepairPending
  }
}

export async function confirmOrcadRepairActiveBuild(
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
