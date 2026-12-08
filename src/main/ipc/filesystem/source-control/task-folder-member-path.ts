import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { normalizeExistingPath } from '../../../filesystem/local-file-io/filesystem-path-containment'
import type { Store } from '../../../persistence/loading-store/store'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'

export async function resolveTaskFolderMemberPath(
  store: Pick<Store, 'getWorktreeMetaForHost'>,
  worktreeId: string,
  requestedPath: string
): Promise<string | null | undefined> {
  const meta = readWorktreeMetaForHost(store, worktreeId, LOCAL_EXECUTION_HOST_ID)
  if (!meta?.taskFolderRoot) {
    return undefined
  }
  const members = meta.taskFolderMembers ?? []
  const target = await normalizeExistingPath(requestedPath).catch(() => null)
  if (!target) {
    return null
  }
  for (const member of members) {
    if (member.kind !== 'git') {
      continue
    }
    const checkoutPath = await normalizeExistingPath(member.checkoutPath).catch(() => null)
    if (checkoutPath === target) {
      return target
    }
  }
  return null
}
