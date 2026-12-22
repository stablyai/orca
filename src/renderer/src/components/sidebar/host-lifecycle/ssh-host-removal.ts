import type { ClearSshHostWorkspacesResult } from './ssh-host-remove-workspaces'

export type SshHostRemovalApi = Pick<typeof window.api.ssh, 'removeTarget' | 'checkRemoveTarget'>

export type SshHostRemovalResult =
  | { removed: true; cleanupError?: string }
  | { removed: false; failedIds: string[]; cleanupError?: string }
  /** The caller gave up while main was checking; nothing was touched. */
  | { removed: false; cancelled: true }

// The preflight allows cancellation. Main rechecks ownership inside the same lifecycle turn as cleanup.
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
      await api.checkRemoveTarget({ id: targetId })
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
    const { failedIds, cleanupError } = await clearWorkspaces()
    // Keep the host if workspace cleanup fails so stranded rows remain reachable for retry.
    return failedIds.length > 0
      ? { removed: false, failedIds, cleanupError }
      : { removed: true, cleanupError }
  }
  await api.removeTarget({ id: targetId })
  return { removed: true }
}
