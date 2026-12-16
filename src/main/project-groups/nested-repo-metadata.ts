import { realpath } from 'node:fs/promises'
import {
  getRepoExecutionHostId,
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import type { Repo } from '../../shared/repository/repo-types'
import type { Store } from '../persistence/loading-store/store'
import { detectRepoLocalMetadata } from '../repository-icons/repo-icon-autodetect'
import { detectLocalImageIcon } from '../repository-icons/repo-icon-file-detection'

export async function detectNestedRepoMetadata(
  repoPath: string,
  canonicalRoot: string | null,
  known: Repo | undefined,
  owner: 'desktop' | 'runtime'
) {
  if (!known) {
    const detected = await detectRepoLocalMetadata({
      repoPath,
      kind: 'git',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    return { detected, target: null, icon: null }
  }

  const target = { id: known.id, path: known.path, host: getRepoExecutionHostId(known) }
  // A paired runtime can stamp its own native rows with the client's runtime address.
  const local =
    isRepoOnCatalogHost(known) ||
    (owner === 'runtime' && target.host.startsWith('runtime:') && !known.connectionId)
  // Older imports skipped detection. An explicit clear is null and must stay cleared.
  if (local && canonicalRoot && known.kind !== 'folder' && known.repoIcon === undefined) {
    const { icon, root } = await detectLocalImageIcon(canonicalRoot)
    // Normalized catalog keys can match distinct folders on case-sensitive filesystems.
    if (
      icon &&
      root === canonicalRoot &&
      (await realpath(target.path).catch(() => null)) === root
    ) {
      return { target, icon }
    }
  }
  return { target, icon: null }
}

// A concurrent add, edit or removal can finish while icon files are being read.
export function applyNestedRepoIconRepair(
  store: Pick<Store, 'updateRepo'>,
  current: Repo | undefined,
  { target, icon }: Awaited<ReturnType<typeof detectNestedRepoMetadata>>
): void {
  if (!target) {
    return
  }
  if (
    !current ||
    current.id !== target.id ||
    getRepoExecutionHostId(current) !== target.host ||
    current.path !== target.path
  ) {
    throw new Error('Project changed during nested import')
  }
  if (icon && current.kind !== 'folder' && current.repoIcon === undefined) {
    store.updateRepo(current, { repoIcon: icon })
  }
}
