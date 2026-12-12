import type { ClearSshHostWorkspacesResult } from './ssh-host-remove-workspaces'
import { unwrapSshTargetRemovalReply } from '../../../../../shared/remote-runtime/ssh/ssh-target-removal-refusal'

export type SshHostRemovalApi = Pick<typeof window.api.ssh, 'removeTarget' | 'checkRemoveTarget'>

export type SshHostRemovalResult =
  | { removed: true }
  | { removed: false; failedIds: string[] }
  /** The caller gave up while main was checking; nothing was touched. */
  | { removed: false; cancelled: true }

/**
 * Removes an SSH host, optionally forgetting its workspaces first. Forgetting is irreversible, so
 * main's refusal (a managed server's host) is asked for before it, and throws with no workspace
 * touched. removeTarget still rechecks at delete; a host claimed in between is refused there.
 */
export async function removeSshHostAndWorkspaces(args: {
  targetId: string
  clearWorkspaces: (() => Promise<ClearSshHostWorkspacesResult>) | null
  /** Read once main's check settles; true stops before any workspace is forgotten, silently. */
  isCancelled: () => boolean
  api: SshHostRemovalApi
}): Promise<SshHostRemovalResult> {
  const { targetId, clearWorkspaces, isCancelled, api } = args
  if (clearWorkspaces) {
    try {
      unwrapSshTargetRemovalReply(await api.checkRemoveTarget({ id: targetId }))
    } catch (error) {
      // A refusal for a dialog already closed is stale; a live one is shown.
      if (isCancelled()) {
        return { removed: false, cancelled: true }
      }
      throw error
    }
    if (isCancelled()) {
      return { removed: false, cancelled: true }
    }
    const { failedIds } = await clearWorkspaces()
    // Keep the host if workspace cleanup fails so stranded rows remain reachable for retry.
    if (failedIds.length > 0) {
      return { removed: false, failedIds }
    }
  }
  unwrapSshTargetRemovalReply(await api.removeTarget({ id: targetId }))
  return { removed: true }
}
