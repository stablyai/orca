import type { Repo } from '../../../shared/repository/repo-types'
import {
  mergeRetiredNameRegistries,
  type RetiredNameRegistry
} from '../../../shared/worktree/naming/retired-name-registry'
import { getRemoteRetirementNamespaceKey } from '../../workspaces/removal/retirement/worktree-name-retirement'
import { getRemoteRetirementNamespaceKeysToRead } from '../../workspaces/removal/retirement/remote-retirement-namespace-reads'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'

export function extractRetiredNameRegistriesByNamespace(
  sourceState: PersistedState,
  sourceRepo: Repo,
  targetSettings: PersistedState['settings']
): Record<string, RetiredNameRegistry> {
  const lookup = (targetId: string) =>
    sourceState.sshTargets.find((target) => target.id === targetId)
  const namespaceKey = getRemoteRetirementNamespaceKey(sourceRepo, sourceState.settings, lookup)
  if (!namespaceKey) {
    return {}
  }
  // Fold pre-identity keys into the canonical namespace so retired names remain unique.
  let merged: RetiredNameRegistry | null = null
  for (const key of getRemoteRetirementNamespaceKeysToRead(
    sourceRepo,
    namespaceKey,
    sourceState.settings,
    lookup
  )) {
    const registry = sourceState.retiredWorktreeNamesByNamespace?.[key]
    if (registry) {
      merged = merged ? mergeRetiredNameRegistries(merged, registry) : registry
    }
  }
  // The target reads the names under the path its own settings give this project.
  const targetKey = getRemoteRetirementNamespaceKey(sourceRepo, targetSettings, lookup)
  return merged && targetKey ? { [targetKey]: merged } : {}
}

export function mergeRetiredNameRegistryMaps(
  base: Record<string, RetiredNameRegistry>,
  incoming: Record<string, RetiredNameRegistry>
): Record<string, RetiredNameRegistry> {
  const merged = { ...base }
  for (const [key, registry] of Object.entries(incoming)) {
    merged[key] = merged[key] ? mergeRetiredNameRegistries(merged[key], registry) : registry
  }
  return merged
}
