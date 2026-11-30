import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import { pairingRevisionOf } from '../runtime-status/runtime-environment-peer-replacement'

export type RemoteServerUpdateCheck = {
  revision: number
  options?: UpdateCheckOptions
  /** Whether this pass checked every listed server without scoping or skipping. */
  fullInventory?: boolean
  /** Listed environment IDs actually checked by this pass. */
  checkedEnvironmentIds?: readonly string[]
  /** Pairing revision observed per checked environment ID. */
  checkedPairingsByEnvironmentId?: Readonly<Record<string, number | null>>
}

export function mergeDeferredRemoteServerUpdateCheck(
  first: RemoteServerUpdateCheck,
  followUp: RemoteServerUpdateCheck,
  wasFullPass: boolean,
  environments: readonly PublicKnownRuntimeEnvironment[]
): RemoteServerUpdateCheck {
  const mergedIds = [
    ...new Set([...(first.checkedEnvironmentIds ?? []), ...(followUp.checkedEnvironmentIds ?? [])])
  ]
  const mergedPairings =
    first.checkedPairingsByEnvironmentId || followUp.checkedPairingsByEnvironmentId
      ? {
          ...first.checkedPairingsByEnvironmentId,
          ...followUp.checkedPairingsByEnvironmentId
        }
      : undefined
  const checked = new Set(mergedIds)
  const listed = environments.filter(isListedRemoteServer)
  const coversAll = listed.every(
    (environment) =>
      checked.has(environment.id) &&
      (!mergedPairings ||
        (Object.hasOwn(mergedPairings, environment.id) &&
          mergedPairings[environment.id] === pairingRevisionOf(environment)))
  )
  return {
    ...followUp,
    fullInventory: wasFullPass && coversAll,
    checkedEnvironmentIds: mergedIds,
    ...(mergedPairings ? { checkedPairingsByEnvironmentId: mergedPairings } : {})
  }
}

/**
 * Whether Start bound to this check may act on the server: the check observed it itself, on the
 * pairing the server has now. A re-pair since is another server the check never saw.
 */
export function remoteServerUpdateCheckCovers(
  check: RemoteServerUpdateCheck | null | undefined,
  environmentId: string,
  currentPairing: number | null | undefined
): boolean {
  if (!check) {
    return true
  }
  if (check.checkedEnvironmentIds && !check.checkedEnvironmentIds.includes(environmentId)) {
    return false
  }
  const pairings = check.checkedPairingsByEnvironmentId
  return (
    !pairings ||
    (Object.hasOwn(pairings, environmentId) && pairings[environmentId] === currentPairing)
  )
}

/** Whether a completed check covers every displayed update entry and listed remote server (and pairing). */
export function checkCoversRemoteServerInventory(
  check: RemoteServerUpdateCheck,
  entries: readonly RemoteServerUpdateEntry[],
  environments: readonly PublicKnownRuntimeEnvironment[]
): boolean {
  if (check.fullInventory === false) {
    return false
  }
  const checked = check.checkedEnvironmentIds ? new Set(check.checkedEnvironmentIds) : null
  const pairings = check.checkedPairingsByEnvironmentId
  if (!checked && !pairings) {
    return true
  }
  const listed = environments.filter(isListedRemoteServer)
  if (
    checked &&
    (!entries.every((entry) => checked.has(entry.environmentId)) ||
      !listed.every((environment) => checked.has(environment.id)))
  ) {
    return false
  }
  if (pairings) {
    for (const entry of entries) {
      if (!Object.hasOwn(pairings, entry.environmentId)) {
        return false
      }
    }
    for (const environment of listed) {
      if (
        !Object.hasOwn(pairings, environment.id) ||
        pairings[environment.id] !== pairingRevisionOf(environment)
      ) {
        return false
      }
    }
  }
  return true
}
