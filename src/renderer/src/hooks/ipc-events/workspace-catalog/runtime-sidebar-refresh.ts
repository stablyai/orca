import { settleAllOrThrowFirst } from '../../../../../shared/concurrency/map-with-concurrency'
import { useAppStore } from '../../../store'
import { captureHostIdentityFence } from '../../../runtime/rpc/environment-revisions/host-identity-fence'
import { isHostCatalogIdentityCurrent } from '../../../store/host-catalog/host-catalog-fence'
import { getEnvironmentSshStateGeneration } from '../../../store/slices/ssh/runtime-environment-ssh'
import {
  recordHostFoldersFailure,
  recordHostFoldersLoad
} from '../../../store/folder-workspaces/host-folder-load-timing'
import { refreshRuntimeProjectWorktreesAndLineage } from './runtime-project-refresh-scheduler'

async function refreshPairedHostFolders(environmentId: string): Promise<void> {
  const store = useAppStore.getState()
  const owner = { runtimeEnvironmentId: environmentId, throwOnError: true as const }
  const startedAt = performance.now()
  const target = { kind: 'environment' as const, environmentId }
  const identity = {
    target,
    identity: captureHostIdentityFence({ target, at: 'local' }),
    sshStateGeneration: getEnvironmentSshStateGeneration(environmentId)
  }
  const [groups, folders] = await Promise.allSettled([
    store.fetchProjectGroups(owner),
    store.fetchFolderWorkspaces(owner)
  ])
  if (groups.status === 'rejected') {
    console.error('Failed to fetch project groups:', groups.reason)
  }
  if (!isHostCatalogIdentityCurrent(useAppStore.getState(), identity)) {
    return
  }
  if (folders.status === 'rejected') {
    recordHostFoldersFailure(folders.reason)
  } else if (groups.status === 'rejected') {
    recordHostFoldersFailure(groups.reason)
  } else {
    recordHostFoldersLoad(performance.now() - startedAt)
  }
}

export async function refreshRuntimeSidebar(
  environmentId: string,
  { refreshGroups = false } = {}
): Promise<void> {
  const store = useAppStore.getState()
  const work: Promise<unknown>[] = [
    store.fetchRuntimeEnvironmentRepos(environmentId, (loadedRepos) =>
      refreshRuntimeProjectWorktreesAndLineage(
        environmentId,
        loadedRepos,
        store.fetchWorktrees,
        store.fetchWorktreeLineage
      )
    )
  ]
  if (refreshGroups) {
    work.push(refreshPairedHostFolders(environmentId))
  }
  await settleAllOrThrowFirst(work)
}
