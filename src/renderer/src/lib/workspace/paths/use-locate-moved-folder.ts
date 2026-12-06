import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { dirname } from '@/lib/path'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { getRepoMainWorktreeId } from '../../../../../shared/worktree/id'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  isConfirmedStaleFolderPathStatus,
  type FolderWorkspacePathStatus
} from '../../../../../shared/folder-workspaces/folder-workspace-path-status'

export type MovedFolderTarget = { rootPath: string; setupId: string }

export const LOCATE_MOVED_FOLDER_FIELDS = [
  'activeRepoId',
  'activeWorktreeId',
  'projects',
  'repos',
  'settings',
  'worktreesByRepo'
] as const

export function canLocateMovedFolder(
  state: Parameters<typeof getLocalProjectExecutionRuntimeContext>[0],
  repo: Repo
): boolean {
  if (isWslUncPath(repo.path)) {
    return false
  }
  const runtime = getLocalProjectExecutionRuntimeContext(
    state,
    getRepoMainWorktreeId(repo),
    undefined,
    undefined,
    { worktree: { repoId: repo.id, path: repo.path }, repo }
  )
  return (
    runtime?.status !== 'repair-required' &&
    !(runtime?.status === 'resolved' && runtime.runtime.kind === 'wsl')
  )
}

export function useLocateMovedFolder(
  target: MovedFolderTarget | null,
  onLocated?: () => void
): {
  staleStatus: FolderWorkspacePathStatus | null
  locating: boolean
  locate: () => void
} {
  const path = target?.rootPath ?? null
  const setupId = target?.setupId ?? null
  const [staleStatus, setStaleStatus] = useState<FolderWorkspacePathStatus | null>(null)
  const [locating, setLocating] = useState(false)

  useEffect(() => {
    let current = true
    setStaleStatus(null)
    if (!path) {
      return
    }
    window.api.folderWorkspaces
      .getPathStatus({ scope: 'path', path, hostId: LOCAL_EXECUTION_HOST_ID })
      .then((status) => {
        if (current) {
          setStaleStatus(isConfirmedStaleFolderPathStatus(status) ? status : null)
        }
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [path])

  const pickAndUpdate = async (): Promise<void> => {
    if (!path || !setupId) {
      return
    }
    const picked = await window.api.shell.pickDirectory({ defaultPath: dirname(path) })
    if (picked) {
      await window.api.projects.updateHostSetup({
        setupId,
        hostId: LOCAL_EXECUTION_HOST_ID,
        updates: { path: picked }
      })
      setStaleStatus(null)
      onLocated?.()
    }
  }

  const locate = (): void => {
    setLocating(true)
    pickAndUpdate()
      .catch((error: unknown) => {
        toast.error(extractIpcErrorMessage(error, String(error)))
      })
      .finally(() => setLocating(false))
  }

  return { staleStatus, locating, locate }
}
