import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getManagedOrcadSshTargetId } from '../../../../shared/execution-host/managed-orcad-execution-host'

type RuntimeEnvironmentCatalog = readonly PublicKnownRuntimeEnvironment[]

type RuntimeEnvironmentCatalogIndex = {
  byId: ReadonlyMap<string, PublicKnownRuntimeEnvironment>
  byManagedSshTargetId: ReadonlyMap<string, PublicKnownRuntimeEnvironment>
  hasWslHost: boolean
}

// Why: store selectors run on every app-store write; the catalog array is replaced, never mutated,
// so one pass per catalog keeps those selectors O(1) between catalog changes.
const indexes = new WeakMap<RuntimeEnvironmentCatalog, RuntimeEnvironmentCatalogIndex>()

function catalogIndex(catalog: RuntimeEnvironmentCatalog): RuntimeEnvironmentCatalogIndex {
  let index = indexes.get(catalog)
  if (!index) {
    const byId = new Map<string, PublicKnownRuntimeEnvironment>()
    const byManagedSshTargetId = new Map<string, PublicKnownRuntimeEnvironment>()
    let hasWslHost = false
    for (const environment of catalog) {
      // First wins, as `find` would.
      if (!byId.has(environment.id)) {
        byId.set(environment.id, environment)
      }
      const managedSshTargetId = getManagedOrcadSshTargetId(environment)
      if (managedSshTargetId && !byManagedSshTargetId.has(managedSshTargetId)) {
        byManagedSshTargetId.set(managedSshTargetId, environment)
      }
      hasWslHost ||= isWslHostRuntimeEnvironment(environment)
    }
    index = { byId, byManagedSshTargetId, hasWslHost }
    indexes.set(catalog, index)
  }
  return index
}

export function runtimeEnvironmentById(
  catalog: RuntimeEnvironmentCatalog | undefined,
  environmentId: string
): PublicKnownRuntimeEnvironment | undefined {
  return catalog ? catalogIndex(catalog).byId.get(environmentId) : undefined
}

export function runtimeEnvironmentByManagedSshTargetId(
  catalog: RuntimeEnvironmentCatalog | undefined,
  sshTargetId: string
): PublicKnownRuntimeEnvironment | undefined {
  return catalog ? catalogIndex(catalog).byManagedSshTargetId.get(sshTargetId) : undefined
}

export function hasWslHostRuntimeEnvironment(
  catalog: RuntimeEnvironmentCatalog | undefined
): boolean {
  return catalog ? catalogIndex(catalog).hasWslHost : false
}
