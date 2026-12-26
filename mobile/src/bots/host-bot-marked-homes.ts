import { groupedBy } from '../../../src/shared/collections/grouped-by'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../src/shared/worktree/host-qualified-identity'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'

/** A host whose bots don't list keeps the homes it marks out of its folders, and says why in one
 *  line. A host too old to mark them can't be told apart from real folders. Returns whether it hid any. */
export function markedHomeHider(
  rows: readonly Worktree[],
  hostOf: (row: Worktree) => ExecutionHostId,
  scanEachTime: boolean,
  listedIdentities: Set<string>
): (hostId: ExecutionHostId) => boolean {
  let markedHomesByHost: Map<ExecutionHostId, Worktree[]> | undefined
  return (hostId) => {
    let hid = false
    const hide = (row: Worktree): void => {
      listedIdentities.add(composeWorktreeHostIdentity(hostId, row.worktreeId))
      hid = true
    }
    if (scanEachTime) {
      for (const row of rows) {
        if (row.botHome === true && hostOf(row) === hostId) {
          hide(row)
        }
      }
    } else {
      markedHomesByHost ??= groupedBy(
        rows.filter((row) => row.botHome === true),
        hostOf
      )
      markedHomesByHost.get(hostId)?.forEach(hide)
    }
    return hid
  }
}
