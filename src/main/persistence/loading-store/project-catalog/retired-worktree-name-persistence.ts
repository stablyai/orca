import { normalizeRetirableGeneratedName } from '../../../workspaces/removal/retirement/retirable-generated-name'
import { recordRetirementNamespaceRegistry } from '../../../workspaces/removal/retirement/worktree-retirement-namespace'
import {
  addRetiredNames,
  EMPTY_RETIRED_NAME_REGISTRY,
  type RetiredNameRegistry
} from '../../../../shared/worktree/naming/retired-name-registry'
import {
  appendDeletedWorkspaceFolderTombstone,
  type DeletedWorkspaceFolderTombstone
} from '../../../../shared/workspace-cleanup/deleted-workspace-folder-tombstone'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import { scheduleSave } from '../profile-writing/write-scheduling'

type RetiredWorktreeNameRuntime = Pick<StoreRuntimeState, 'state'>

const retiredWorktreeNamePersistenceContext = Symbol('RetiredWorktreeNamePersistence')
type RetiredWorktreeNamePersistenceContext = {
  runtime: RetiredWorktreeNameRuntime
  scheduling: WriteSchedulingOperations
}

export class RetiredWorktreeNamePersistence {
  readonly [retiredWorktreeNamePersistenceContext]: RetiredWorktreeNamePersistenceContext

  constructor(runtime: RetiredWorktreeNameRuntime, scheduling: WriteSchedulingOperations) {
    this[retiredWorktreeNamePersistenceContext] = { runtime, scheduling }
  }

  getRetiredWorktreeNameRegistry(repoId: string): RetiredNameRegistry {
    const stored =
      this[retiredWorktreeNamePersistenceContext].runtime.state.retiredWorktreeNamesByRepo?.[repoId]
    return stored
      ? { exhaustedTiers: stored.exhaustedTiers, names: [...stored.names] }
      : EMPTY_RETIRED_NAME_REGISTRY
  }

  getRetiredWorktreeNameRegistryForNamespace(namespaceKey: string): RetiredNameRegistry {
    const stored =
      this[retiredWorktreeNamePersistenceContext].runtime.state.retiredWorktreeNamesByNamespace?.[
        namespaceKey
      ]
    return stored
      ? { exhaustedTiers: stored.exhaustedTiers, names: [...stored.names] }
      : EMPTY_RETIRED_NAME_REGISTRY
  }

  addRetiredWorktreeName(repoId: string, name: string): void {
    const normalized = normalizeRetirableGeneratedName(name)
    if (!repoId || !normalized) {
      return
    }
    applyRetiredWorktreeNames(this, repoId, [normalized])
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
    return incoming.size > 0 && applyRetiredWorktreeNames(this, repoId, incoming)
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
    this[retiredWorktreeNamePersistenceContext].runtime.state.retiredWorktreeNamesByNamespace ??= {}
    recordRetirementNamespaceRegistry(
      this[retiredWorktreeNamePersistenceContext].runtime.state.retiredWorktreeNamesByNamespace,
      namespaceKey,
      next
    )
    scheduleSave(this[retiredWorktreeNamePersistenceContext].scheduling, [
      'retiredWorktreeNamesByNamespace'
    ])
    return true
  }

  getDeletedWorkspaceFolders(): DeletedWorkspaceFolderTombstone[] {
    return (
      this[retiredWorktreeNamePersistenceContext].runtime.state.deletedWorkspaceFolders ?? []
    ).map((entry) => ({
      ...entry,
      ...(entry.priorPaths ? { priorPaths: [...entry.priorPaths] } : {})
    }))
  }

  recordDeletedWorkspaceFolder(
    entry: DeletedWorkspaceFolderTombstone,
    now = Date.now(),
    options?: { preserveExisting?: boolean }
  ): void {
    const { runtime, scheduling } = this[retiredWorktreeNamePersistenceContext]
    const prev = runtime.state.deletedWorkspaceFolders
    const next = appendDeletedWorkspaceFolderTombstone(prev, entry, now, options)
    if (
      options?.preserveExisting &&
      prev &&
      prev.length === next.length &&
      JSON.stringify(prev) === JSON.stringify(next)
    ) {
      return
    }
    runtime.state.deletedWorkspaceFolders = next
    scheduleSave(scheduling, ['deletedWorkspaceFolders'])
  }
}

export function applyRetiredWorktreeNames(
  owner: RetiredWorktreeNamePersistence,
  repoId: string,
  names: Iterable<string>
): boolean {
  const next = addRetiredNames(owner.getRetiredWorktreeNameRegistry(repoId), names)
  if (!next) {
    return false
  }
  owner[retiredWorktreeNamePersistenceContext].runtime.state.retiredWorktreeNamesByRepo ??= {}
  owner[retiredWorktreeNamePersistenceContext].runtime.state.retiredWorktreeNamesByRepo[repoId] =
    next
  scheduleSave(owner[retiredWorktreeNamePersistenceContext].scheduling, [
    'retiredWorktreeNamesByRepo'
  ])
  return true
}
