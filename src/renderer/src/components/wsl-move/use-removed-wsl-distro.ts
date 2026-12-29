import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { useLocalFolderWorkspace } from './use-local-folder-workspace'
import { useWslBridgeDistroRegistry } from './wsl-bridge-distro-registry'
import { wslDistroNotInstalled } from './wsl-bridge-offline'
import { useWslBridgeOfflineSubject } from './use-wsl-bridge-offline-distro'

/** The distro an offline project's files were in, once WSL no longer lists it; null otherwise. */
export function useRemovedWslDistro(
  repoId: string,
  folderWorkspaceId: string | null,
  hostId: string | null
): string | null {
  const repo = useAppStoreKey('repos', (repos) =>
    repos.find(
      (row) =>
        row.id === repoId &&
        hostId === LOCAL_EXECUTION_HOST_ID &&
        getRepoExecutionHostId(row) === LOCAL_EXECUTION_HOST_ID
    )
  )
  const folder = useLocalFolderWorkspace(folderWorkspaceId ?? '')
  const subject = useWslBridgeOfflineSubject(
    folder ? { path: folder.folderPath, executionHostId: LOCAL_EXECUTION_HOST_ID } : (repo ?? null)
  )
  const registry = useWslBridgeDistroRegistry((s) => s.registry)
  // A Windows drive seen through the distro keeps its files.
  return subject && !subject.drive && wslDistroNotInstalled(registry, subject.distro)
    ? subject.distro
    : null
}
