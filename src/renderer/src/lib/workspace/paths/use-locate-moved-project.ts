import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import {
  isConfirmedStaleFolderPathStatus,
  type FolderWorkspacePathStatus
} from '../../../../../shared/folder-workspaces/folder-workspace-path-status'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { getProjectHostSetupForRepo } from '../../../../../shared/project/host-setup/project-host-setup-lookup'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'

export function isRelocatableLocalRepo(repo: Repo | null | undefined): repo is Repo {
  return Boolean(
    repo &&
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    !repo.connectionId &&
    !isWslUncPath(repo.path)
  )
}

export async function relocateLocalRepoWithPicker(repo: Repo): Promise<boolean> {
  if (!isRelocatableLocalRepo(repo)) {
    return false
  }
  const pickedPath = repo.pendingChatRelocation?.toRoot ?? (await window.api.repos.pickFolder())
  if (!pickedPath) {
    return false
  }
  const setup = getProjectHostSetupForRepo(useAppStore.getState().projectHostSetups, repo)
  const updated = await appStoreActions.updateProjectHostSetup({
    setupId: setup.id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    updates: { path: pickedPath }
  })
  if (!updated) {
    return false
  }
  toast.success(
    translate('auto.lib.workspace.locateMovedProject.relocated', 'Project location updated')
  )
  return true
}

export async function relocateLocalFolderWorkspaceWithPicker(
  workspace: FolderWorkspace
): Promise<boolean> {
  if (workspace.connectionId || isWslUncPath(workspace.folderPath)) {
    return false
  }
  const pickedPath = await window.api.repos.pickFolder()
  if (!pickedPath) {
    return false
  }
  const updated = await appStoreActions.updateFolderWorkspace(workspace.id, {
    folderPath: pickedPath
  })
  if (!updated) {
    return false
  }
  toast.success(
    translate('auto.lib.workspace.locateMovedProject.relocated', 'Project location updated')
  )
  return true
}

export function useLocateMovedProject(
  repo: Repo | null | undefined,
  options?: { enabled?: boolean; onRelocated?: () => void }
): {
  pathStatus: FolderWorkspacePathStatus | null
  isMissing: boolean
  locating: boolean
  locate: () => Promise<boolean>
} {
  const enabled = (options?.enabled ?? true) && isRelocatableLocalRepo(repo)
  const repoPath = enabled && repo ? repo.path : null
  const [statusRecord, setStatusRecord] = useState<{
    path: string
    status: FolderWorkspacePathStatus
  } | null>(null)
  const [locating, setLocating] = useState(false)

  useEffect(() => {
    if (!repoPath) {
      return
    }
    let requestId = 0
    const refresh = async (): Promise<void> => {
      const id = ++requestId
      const status = await window.api.folderWorkspaces
        .getPathStatus({ scope: 'path', path: repoPath })
        .catch((): FolderWorkspacePathStatus => ({
          path: repoPath,
          exists: false,
          reason: 'unavailable'
        }))
      if (requestId === id) {
        setStatusRecord({ path: repoPath, status })
      }
    }
    const onFocus = (): void => {
      void refresh()
    }
    onFocus()
    window.addEventListener('focus', onFocus)
    return () => {
      requestId += 1
      window.removeEventListener('focus', onFocus)
    }
  }, [repoPath, repo])

  const pathStatus =
    repoPath !== null && statusRecord?.path === repoPath ? statusRecord.status : null
  const isMissing =
    Boolean(enabled && repo?.pendingChatRelocation) || isConfirmedStaleFolderPathStatus(pathStatus)
  const onRelocated = options?.onRelocated

  const locate = useCallback(async (): Promise<boolean> => {
    if (!repo || locating) {
      return false
    }
    setLocating(true)
    try {
      const relocated = await relocateLocalRepoWithPicker(repo)
      if (relocated) {
        onRelocated?.()
      }
      return relocated
    } finally {
      setLocating(false)
    }
  }, [repo, locating, onRelocated])

  return { pathStatus, isMissing, locating, locate }
}
