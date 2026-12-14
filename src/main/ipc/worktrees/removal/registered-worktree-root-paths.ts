import { isDescendantOrEqual } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { RegisteredOwner } from './registered-worktree-root-owner'
import type { RegisteredWorktreeRootStore as Store } from './registered-worktree-root-store'

export function getRegisteredRootOwnerMatches(
  owners: ReadonlyMap<string, RegisteredOwner>,
  rootPath: string
): { owner: RegisteredOwner; revision: number; workspaceId: string }[] {
  return [...owners.values()]
    .filter(
      (owner) =>
        owner.listed?.has(rootPath) || owner.recovered.has(rootPath) || owner.aliases.has(rootPath)
    )
    .flatMap((owner) => {
      const workspaceIds = new Set(owner.aliases.get(rootPath))
      if (owner.listed?.has(rootPath) || owner.recovered.has(rootPath)) {
        workspaceIds.add(composeWorktreeId(owner.repoId, rootPath))
      }
      return [...workspaceIds].map((workspaceId) => ({
        owner,
        revision: owner.revision,
        workspaceId
      }))
    })
}

export function addRegisteredRootAlias(
  owner: RegisteredOwner,
  rootPath: string,
  workspaceId: string
): void {
  const workspaceIds = owner.aliases.get(rootPath) ?? new Set<string>()
  workspaceIds.add(workspaceId)
  owner.aliases.set(rootPath, workspaceIds)
}

export function createRootPathReader(
  owners: ReadonlyMap<string, RegisteredOwner>,
  ensureAuthorizedRootsCache: (store: Store) => Promise<void>
): (store: Store) => Promise<
  {
    repoId: string
    workspaceId: string
    executionHostId: RegisteredOwner['executionHostId']
    rootPath: string
  }[]
> {
  return async (store) => {
    await ensureAuthorizedRootsCache(store)
    return [...owners.values()].flatMap((owner) => {
      const roots = new Map<string, { rootPath: string; workspaceId: string }>()
      for (const rootPath of [...(owner.listed ?? []), ...owner.recovered]) {
        const workspaceId = composeWorktreeId(owner.repoId, rootPath)
        roots.set(JSON.stringify([rootPath, workspaceId]), { rootPath, workspaceId })
      }
      for (const [rootPath, workspaceIds] of owner.aliases) {
        for (const workspaceId of workspaceIds) {
          roots.set(JSON.stringify([rootPath, workspaceId]), { rootPath, workspaceId })
        }
      }
      return [...roots.values()].map(({ rootPath, workspaceId }) => ({
        repoId: owner.repoId,
        workspaceId,
        executionHostId: owner.executionHostId,
        rootPath
      }))
    })
  }
}

export function isPathInsideRegisteredRoots(
  targetPath: string,
  roots: ReadonlySet<string>
): boolean {
  for (const root of roots) {
    if (isDescendantOrEqual(targetPath, root)) {
      return true
    }
  }
  return false
}
