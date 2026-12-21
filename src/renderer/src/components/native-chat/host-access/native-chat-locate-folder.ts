import { useCallback, useMemo, useState } from 'react'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRelocatableLocalRepo,
  relocateLocalFolderWorkspaceWithPicker,
  relocateLocalRepoWithPicker
} from '@/lib/workspace/paths/use-locate-moved-project'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'

export type NativeChatLocateFolder = {
  busy: boolean
  run: () => void
}

type LocateTarget =
  | { kind: 'repo'; repoId: string }
  | { kind: 'folder'; folderWorkspaceId: string }
  | null

function resolveLocateTarget(
  target: RuntimeClientTarget,
  worktreeId: string | null,
  active: boolean
): LocateTarget {
  if (!active || target.kind !== 'local' || !worktreeId) {
    return null
  }
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return { kind: 'folder', folderWorkspaceId: scope.folderWorkspaceId }
  }
  const rawWorktreeId = scope?.type === 'worktree' ? scope.worktreeId : worktreeId
  const repoId = getRepoIdFromWorktreeId(rawWorktreeId)
  return repoId ? { kind: 'repo', repoId } : null
}

/** Lets a local chat whose folder was renamed relocate its project or folder workspace in place. */
export function useNativeChatLocateFolder(input: {
  target: RuntimeClientTarget
  worktreeId: string | null
  active: boolean
  onRelocated: () => void
}): NativeChatLocateFolder | null {
  const { onRelocated } = input
  const locateTarget = resolveLocateTarget(input.target, input.worktreeId, input.active)
  const repo = useAppStoreKeyWhen(
    locateTarget?.kind === 'repo',
    'repos',
    (repos) =>
      locateTarget?.kind === 'repo'
        ? (repos.find(
            (entry) => entry.id === locateTarget.repoId && isRelocatableLocalRepo(entry)
          ) ?? null)
        : null,
    null
  )
  const folderWorkspace = useAppStoreFieldsWhen(
    locateTarget?.kind === 'folder',
    ['folderWorkspaces', 'projectGroups'],
    ({ folderWorkspaces, projectGroups }) =>
      locateTarget?.kind === 'folder'
        ? (folderWorkspaces.find(
            (entry) =>
              entry.id === locateTarget.folderWorkspaceId &&
              getFolderWorkspaceHostId(entry, projectGroups) === LOCAL_EXECUTION_HOST_ID &&
              !entry.connectionId &&
              !isWslUncPath(entry.folderPath)
          ) ?? null)
        : null,
    null
  )
  const [busy, setBusy] = useState(false)
  const run = useCallback(() => {
    if (busy || (!repo && !folderWorkspace)) {
      return
    }
    setBusy(true)
    void (
      repo
        ? relocateLocalRepoWithPicker(repo)
        : relocateLocalFolderWorkspaceWithPicker(folderWorkspace!)
    )
      .then((relocated) => {
        if (relocated) {
          onRelocated()
        }
      })
      .finally(() => setBusy(false))
  }, [busy, repo, folderWorkspace, onRelocated])

  return useMemo(
    () => (repo || folderWorkspace ? { busy, run } : null),
    [repo, folderWorkspace, busy, run]
  )
}
