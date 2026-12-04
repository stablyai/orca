import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  checkingRemoteServerUpdateEntry,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'

export type RemoteServerUpdateCheck = {
  revision: number
  options?: UpdateCheckOptions
  /** Whether this pass checked every listed server without scoping or skipping. */
  fullInventory?: boolean
  /** Listed environment IDs actually checked by this pass. */
  checkedEnvironmentIds?: readonly string[]
}

export function listedRemoteServerIds(
  environments: readonly PublicKnownRuntimeEnvironment[]
): string[] {
  return environments.filter(isListedRemoteServer).map((environment) => environment.id)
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
  const checked = new Set(mergedIds)
  return {
    ...followUp,
    fullInventory:
      wasFullPass && listedRemoteServerIds(environments).every((id) => checked.has(id)),
    checkedEnvironmentIds: mergedIds
  }
}

/** Whether Start bound to this check may act on the server: the check observed it itself. */
export function remoteServerUpdateCheckCovers(
  check: RemoteServerUpdateCheck | null | undefined,
  environmentId: string
): boolean {
  return !check?.checkedEnvironmentIds || check.checkedEnvironmentIds.includes(environmentId)
}

/** Whether a completed check covers every displayed update entry and listed remote server. */
export function checkCoversRemoteServerInventory(
  check: RemoteServerUpdateCheck,
  entries: readonly RemoteServerUpdateEntry[],
  environments: readonly PublicKnownRuntimeEnvironment[]
): boolean {
  if (check.fullInventory === false) {
    return false
  }
  if (!check.checkedEnvironmentIds) {
    return true
  }
  const checked = new Set(check.checkedEnvironmentIds)
  return (
    entries.every((entry) => checked.has(entry.environmentId)) &&
    listedRemoteServerIds(environments).every((id) => checked.has(id))
  )
}

export function planRemoteServerUpdateRefresh(input: {
  environments: readonly PublicKnownRuntimeEnvironment[]
  previous: ReadonlyMap<string, RemoteServerUpdateEntry>
  environmentIds: ReadonlySet<string> | null
  runningPhases: ReadonlySet<RemoteServerUpdateEntry['phase']>
  checkOptions: UpdateCheckOptions | undefined
  batchRunning: boolean
}): {
  targetedEnvironments: PublicKnownRuntimeEnvironment[]
  skippedExplicitIds: string[]
  initial: Map<string, RemoteServerUpdateEntry>
  changed: boolean
} {
  const targetedEnvironments: PublicKnownRuntimeEnvironment[] = []
  const skippedExplicitIds: string[] = []
  const initial = new Map<string, RemoteServerUpdateEntry>()
  let changed = false
  for (const environment of input.environments) {
    const existing = input.previous.get(environment.id)
    const targeted = input.environmentIds === null || input.environmentIds.has(environment.id)
    if (targeted && (!existing || !input.runningPhases.has(existing.phase))) {
      targetedEnvironments.push(environment)
    } else if (targeted && input.checkOptions && input.batchRunning) {
      skippedExplicitIds.push(environment.id)
    }
    if (existing) {
      const kept =
        existing.name === environment.name ? existing : { ...existing, name: environment.name }
      if (kept !== existing) {
        changed = true
      }
      initial.set(environment.id, kept)
    } else if (targeted) {
      changed = true
      initial.set(environment.id, checkingRemoteServerUpdateEntry(environment))
    }
  }
  return { targetedEnvironments, skippedExplicitIds, initial, changed }
}
