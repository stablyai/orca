import {
  getOrcadSshDeployment,
  type PublicKnownRuntimeEnvironment
} from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import {
  checkingRemoteServerUpdateEntry,
  inspectRemoteServerUpdate,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { countOrcadTerminals } from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { managedServerOutcomeLabel } from '@/components/settings/runtime-environments/managed-servers/managed-server-copy'
import { remoteServerUpdateErrorMessage } from '@/runtime/hosts/updates/remote-server-update-errors'
import { createTransport } from './remote-server-update-store-transport'

export async function inspectServerUpdate(
  environment: PublicKnownRuntimeEnvironment,
  clientVersion: string,
  owned: () => boolean,
  checkOptions?: UpdateCheckOptions
): Promise<RemoteServerUpdateEntry> {
  const base = checkingRemoteServerUpdateEntry(environment)
  const managed = window.api.runtimeEnvironments.managedOrcad
  const deployment = getOrcadSshDeployment(environment)
  if (!deployment) {
    return inspectRemoteServerUpdate(
      environment,
      clientVersion,
      createTransport(undefined, owned),
      checkOptions
    )
  }
  if (!managed) {
    return { ...base, phase: 'manual' }
  }
  try {
    if (!owned()) {
      return base
    }
    const status = await managed.getStatus({ selector: environment.id })
    const entry = {
      ...base,
      clientVersion,
      currentVersion: status.activeAppVersion ?? null,
      managedSshActiveVersion: status.activeVersion,
      liveLeafCount: countOrcadTerminals(status.terminals) ?? 0
    }
    // A release-track override cannot change the bundle this desktop can install over SSH.
    if (
      checkOptions?.includePrerelease ||
      checkOptions?.includePerfPrerelease ||
      status.recovery ||
      status.migration ||
      !status.activeVersion ||
      status.sshTargetId !== deployment.sshTargetId
    ) {
      return { ...entry, phase: 'manual' }
    }
    if (!status.availableUpdate) {
      return { ...entry, phase: 'current' }
    }
    return {
      ...entry,
      phase: 'available',
      targetVersion: clientVersion,
      managedSshOffer: {
        sshTargetId: deployment.sshTargetId,
        sshTargetGeneration: deployment.sshTargetGeneration,
        bundledVersion: status.availableUpdate
      }
    }
  } catch (error) {
    return { ...base, phase: 'offline', error: remoteServerUpdateErrorMessage(error) }
  }
}

// Seeing the installed build is not proof that the preceding update completed readiness and pairing.
export function retainManagedSshReadinessFailure(
  previous: RemoteServerUpdateEntry | undefined,
  entry: RemoteServerUpdateEntry
): RemoteServerUpdateEntry | undefined {
  if (
    entry.phase === 'current' &&
    previous?.phase === 'failed' &&
    previous.managedSshOffer?.bundledVersion === entry.managedSshActiveVersion &&
    previous.managedSshOffer
  ) {
    return { ...previous, currentVersion: entry.currentVersion }
  }
  return undefined
}

export async function runManagedSshUpdate(
  entry: RemoteServerUpdateEntry,
  owned: () => boolean
): Promise<RemoteServerUpdateEntry> {
  const managed = window.api.runtimeEnvironments.managedOrcad
  const offer = entry.managedSshOffer
  if (!managed || !offer) {
    return { ...entry, phase: 'manual' }
  }
  try {
    const selector = { selector: entry.environmentId }
    const status = await managed.getStatus(selector)
    if (!owned()) {
      return entry
    }
    if (status.recovery || status.migration || status.sshTargetId !== offer.sshTargetId) {
      return { ...entry, phase: 'manual', managedSshOffer: undefined }
    }
    if (
      status.activeVersion !== offer.bundledVersion &&
      status.availableUpdate !== offer.bundledVersion
    ) {
      return { ...entry, phase: 'manual', managedSshOffer: undefined }
    }
    const result = await managed.update({ ...selector, offer })
    if (result.outcome === 'deferred') {
      return { ...entry, phase: 'deferred', error: managedServerOutcomeLabel(result) }
    }
    return { ...entry, phase: 'updated', currentVersion: entry.targetVersion, error: null }
  } catch (error) {
    return { ...entry, phase: 'failed', error: remoteServerUpdateErrorMessage(error) }
  }
}
