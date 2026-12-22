import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type {
  OrcadMigrationCatalogPayload,
  OrcadMigrationDormantStatePayload
} from '../../../../../shared/orcad-migration/orcad-migration-manifest'
import type { PersistedState } from '../../../../../shared/orca-profiles/persisted-state-types'
import {
  isEmptyRetiredNameRegistry,
  mergeRetiredNameRegistries,
  type RetiredNameRegistry
} from '../../../../../shared/worktree/naming/retired-name-registry'
import { getRemoteRetirementNamespaceKey } from '../../../../workspaces/removal/retirement/worktree-name-retirement'
import {
  getRemoteRetirementNamespaceKeysToRead,
  withoutHostWorkspaceDirectory
} from '../../../../workspaces/removal/retirement/remote-retirement-namespace-reads'
import {
  swapRetirementNamespaceHost,
  retirementHostIdentity
} from '../../../../workspaces/removal/retirement/worktree-retirement-namespace'
import { compareKeys } from '../catalog/orcad-source-key-order'

const EMPTY_REGISTRY: RetiredNameRegistry = { exhaustedTiers: 0, names: [] }

export function collectOrcadMigrationRetiredWorktreeNamespaces(
  state: PersistedState,
  catalog: Pick<OrcadMigrationCatalogPayload, 'repositories'>
): OrcadMigrationDormantStatePayload['retiredWorktreeNamespaces'] {
  const lookup = (targetId: string) => state.sshTargets.find((target) => target.id === targetId)
  const byDestination = new Map<
    string,
    { sourceNamespaceKeys: Set<string>; registry: RetiredNameRegistry }
  >()
  for (const repo of catalog.repositories) {
    const canonicalSource = getRemoteRetirementNamespaceKey(repo, state.settings, lookup)
    if (!canonicalSource) {
      continue
    }
    const sourceNamespaceKeys = getRemoteRetirementNamespaceKeysToRead(
      repo,
      canonicalSource,
      state.settings,
      lookup
    ).filter((key) => state.retiredWorktreeNamesByNamespace?.[key] !== undefined)
    if (sourceNamespaceKeys.length === 0) {
      continue
    }
    const registry = sourceNamespaceKeys.reduce(
      (merged, key) =>
        mergeRetiredNameRegistries(
          merged,
          state.retiredWorktreeNamesByNamespace?.[key] ?? { exhaustedTiers: 0, names: [] }
        ),
      EMPTY_REGISTRY
    )
    if (isEmptyRetiredNameRegistry(registry)) {
      continue
    }
    // The migrated catalog carries no per-host directory, so the destination never reads its key.
    const transferredSource = getRemoteRetirementNamespaceKey(
      repo,
      withoutHostWorkspaceDirectory(state.settings),
      lookup
    )
    if (!transferredSource) {
      continue
    }
    const namespaceKey = swapRetirementNamespaceHost(
      transferredSource,
      retirementHostIdentity(repo, lookup),
      LOCAL_EXECUTION_HOST_ID
    )
    if (!namespaceKey) {
      continue
    }
    const existing = byDestination.get(namespaceKey)
    byDestination.set(namespaceKey, {
      sourceNamespaceKeys: new Set([
        ...(existing?.sourceNamespaceKeys ?? []),
        ...sourceNamespaceKeys
      ]),
      registry: existing ? mergeRetiredNameRegistries(existing.registry, registry) : registry
    })
  }
  return [...byDestination.entries()]
    .map(([namespaceKey, entry]) => ({
      namespaceKey,
      sourceNamespaceKeys: [...entry.sourceNamespaceKeys].sort(compareKeys),
      registry: entry.registry
    }))
    .sort((left, right) => compareKeys(left.namespaceKey, right.namespaceKey))
}
