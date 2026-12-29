import { normalizeRetirableGeneratedName } from '../../../workspaces/removal/retirement/retirable-generated-name'
import { recordRetirementNamespaceRegistry } from '../../../workspaces/removal/retirement/worktree-retirement-namespace'
import {
  addRetiredNames,
  EMPTY_RETIRED_NAME_REGISTRY,
  type RetiredNameRegistry
} from '../../../../shared/worktree/naming/retired-name-registry'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'

type RetiredWorktreeNameRuntime = Pick<StoreRuntimeState, 'state'>

export class RetiredWorktreeNamePersistence {
  constructor(
    private readonly runtime: RetiredWorktreeNameRuntime,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  getRetiredWorktreeNameRegistry(repoId: string): RetiredNameRegistry {
    const stored = this.runtime.state.retiredWorktreeNamesByRepo?.[repoId]
    return stored
      ? { exhaustedTiers: stored.exhaustedTiers, names: [...stored.names] }
      : EMPTY_RETIRED_NAME_REGISTRY
  }

  getRetiredWorktreeNameRegistryForNamespace(namespaceKey: string): RetiredNameRegistry {
    const stored = this.runtime.state.retiredWorktreeNamesByNamespace?.[namespaceKey]
    return stored
      ? { exhaustedTiers: stored.exhaustedTiers, names: [...stored.names] }
      : EMPTY_RETIRED_NAME_REGISTRY
  }

  addRetiredWorktreeName(repoId: string, name: string): void {
    const normalized = normalizeRetirableGeneratedName(name)
    if (!repoId || !normalized) {
      return
    }
    this.applyRetiredWorktreeNames(repoId, [normalized])
  }

  mergeRetiredWorktreeNames(repoId: string, names: Iterable<string>): boolean {
    if (!repoId) {
      return false
    }
    const incoming = new Set<string>()
    for (const name of names) {
      const normalized = normalizeRetirableGeneratedName(name)
      if (normalized) {
        incoming.add(normalized)
      }
    }
    return incoming.size > 0 && this.applyRetiredWorktreeNames(repoId, incoming)
  }

  mergeRetiredWorktreeNamesForNamespace(namespaceKey: string, names: Iterable<string>): boolean {
    if (!namespaceKey) {
      return false
    }
    const normalized = new Set<string>()
    for (const name of names) {
      const candidate = normalizeRetirableGeneratedName(name)
      if (candidate) {
        normalized.add(candidate)
      }
    }
    const next = addRetiredNames(
      this.getRetiredWorktreeNameRegistryForNamespace(namespaceKey),
      normalized
    )
    if (!next) {
      return false
    }
    this.runtime.state.retiredWorktreeNamesByNamespace ??= {}
    recordRetirementNamespaceRegistry(
      this.runtime.state.retiredWorktreeNamesByNamespace,
      namespaceKey,
      next
    )
    this.scheduling.scheduleSave(['retiredWorktreeNamesByNamespace'])
    return true
  }

  private applyRetiredWorktreeNames(repoId: string, names: Iterable<string>): boolean {
    const next = addRetiredNames(this.getRetiredWorktreeNameRegistry(repoId), names)
    if (!next) {
      return false
    }
    this.runtime.state.retiredWorktreeNamesByRepo ??= {}
    this.runtime.state.retiredWorktreeNamesByRepo[repoId] = next
    this.scheduling.scheduleSave(['retiredWorktreeNamesByRepo'])
    return true
  }
}
