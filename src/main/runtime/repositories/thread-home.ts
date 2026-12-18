import { mkdir, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { profileStateRoot } from '../../bots/profile-state-root'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { FolderWorkspaceCreateResult } from '../../../shared/folder-workspaces/folder-workspace-create'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'

export function threadHomePath() {
  return join(profileStateRoot(), 'threads', 'home')
}

export function isThreadHomeGroup(group: ProjectGroup, path: string) {
  return (
    group.createdFrom === 'thread-home' &&
    isRepoOnCatalogHost(group) &&
    typeof group.parentPath === 'string' &&
    normalizeRuntimePathForComparison(group.parentPath) === normalizeRuntimePathForComparison(path)
  )
}

const pending = new WeakMap<RuntimeStore, Promise<FolderWorkspaceCreateResult>>()

export function ensureThreadHome(
  store: RuntimeStore,
  create: (projectGroupId: string) => Promise<FolderWorkspaceCreateResult>
) {
  const current = pending.get(store)
  if (current) {
    return current
  }
  const task = allocate(store, create).finally(() => pending.delete(store))
  pending.set(store, task)
  return task
}

async function allocate(
  store: RuntimeStore,
  create: (projectGroupId: string) => Promise<FolderWorkspaceCreateResult>
) {
  const path = threadHomePath()
  await mkdir(path, { recursive: true })
  if (!(await lstat(path)).isDirectory()) {
    throw new Error('Thread home must be a directory')
  }
  const group =
    store.getProjectGroups?.().find((group) => isThreadHomeGroup(group, path)) ??
    store.createProjectGroup?.({ name: 'Home', parentPath: path, createdFrom: 'thread-home' })
  if (!group) {
    throw new Error('Could not create thread home')
  }
  const workspace = store
    .getFolderWorkspaces?.()
    .find(
      (row) =>
        row.projectGroupId === group.id &&
        normalizeRuntimePathForComparison(row.folderPath) ===
          normalizeRuntimePathForComparison(path) &&
        !row.isArchived &&
        isRepoOnCatalogHost(row) &&
        !row.orchestrationProvenance &&
        !row.botOwner
    )
  return workspace ? { folderWorkspace: workspace } : create(group.id)
}
