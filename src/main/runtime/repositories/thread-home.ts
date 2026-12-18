import type { RuntimeGroupFolderCreateInput } from '../workspaces/creation/runtime-group-folder-setup'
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
    // Older profile readers round-trip an unknown group origin as manual.
    (group.createdFrom === 'thread-home' ||
      (group.createdFrom === 'manual' &&
        group.name === 'Home' &&
        !group.parentGroupId &&
        !group.hookSettings)) &&
    isRepoOnCatalogHost(group) &&
    typeof group.parentPath === 'string' &&
    normalizeRuntimePathForComparison(group.parentPath) === normalizeRuntimePathForComparison(path)
  )
}

const allocationFields = new Set([
  'projectGroupId',
  'agentLaunchMode',
  'creatorProvenance',
  'rendererOwnsSetup',
  'signal',
  'terminalImageViewerSupported'
])

// Home only allocates. Refuse create-and-launch requests before committing a workspace.
export function isThreadHomeAllocation(input: RuntimeGroupFolderCreateInput) {
  return (
    input.agentLaunchMode === 'structured' &&
    Object.entries(input).every(([key, value]) => value === undefined || allocationFields.has(key))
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
