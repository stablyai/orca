import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isEquivalentPaneKey } from './pane-key-match'

/** Open, and not revoked: worker-stop revokes the capability at once, before the stop is proven and
 *  settles the Dispatch. */
export function dispatchReadsMail(dispatch: {
  status: string
  capability_revoked_at: string | null
}): boolean {
  return (
    (dispatch.status === 'pending' || dispatch.status === 'dispatched') &&
    !dispatch.capability_revoked_at
  )
}

export function activeDispatchMailboxBranch(
  byHandle: readonly unknown[],
  paneKey: string | undefined,
  byExactPane: readonly unknown[] = []
): 'handle' | 'pane' | 'suffix' {
  if (byHandle.length > 0 || !paneKey) {
    return 'handle'
  }
  return byExactPane.length > 0 || !parsePaneKey(paneKey) ? 'pane' : 'suffix'
}

export function equivalentDispatchMailboxOwners<T extends { assignee_pane_key: string | null }>(
  candidates: T[],
  paneKey: string
): T[] {
  return candidates.filter(
    (dispatch) =>
      dispatch.assignee_pane_key !== null &&
      isEquivalentPaneKey(dispatch.assignee_pane_key, paneKey)
  )
}
