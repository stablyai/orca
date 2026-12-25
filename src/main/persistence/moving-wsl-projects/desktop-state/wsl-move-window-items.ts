import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { PersistedOwnershipWindowRecord } from '../../../../shared/window-ownership/window-claim-restore'
import {
  remappedItemHolders,
  remapWindowPayload,
  type WindowItemRemap
} from '../../../../shared/window-ownership/window-claim-workspace-migration'
import {
  decodeWindowOwnershipPayload,
  encodeWindowOwnershipPayload
} from '../../../../shared/window-ownership/window-claims'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { WSL_MOVE_CUTOVER_PHASES } from '../../../../shared/wsl-move/wsl-move-cutover'
import { listWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { wslMoveDesktopRewriteContext } from './wsl-move-desktop-rewrite'
import { wslMoveRewriteScope } from './wsl-move-rewrite-scope'

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

/** Where the committed moves took this computer's projects and workspaces, as windows name them. */
export function wslMovedWindowItems(userDataPath: string): WindowItemRemap {
  const scopes = listWslMoveCutovers(userDataPath)
    .filter(({ phase }) => WSL_MOVE_CUTOVER_PHASES.indexOf(phase) >= COMMITTED_FROM)
    .map((cutover) => wslMoveRewriteScope(wslMoveDesktopRewriteContext(userDataPath, cutover)))
  return {
    workspace: (ref) => {
      const scope =
        ref.hostId === LOCAL_EXECUTION_HOST_ID
          ? scopes.find(({ inScope }) => inScope(ref.workspaceKey))
          : undefined
      if (!scope) {
        return ref
      }
      const isFolder = parseWorkspaceKey(ref.workspaceKey)?.type === 'folder'
      const workspaceKey = isFolder ? ref.workspaceKey : scope.worktreeId(ref.workspaceKey)
      // Only a worktree the move left here keeps its id.
      return !isFolder && workspaceKey === ref.workspaceKey
        ? ref
        : { hostId: scope.destinationHostId, workspaceKey }
    },
    projectHost: (hostId, repoId) =>
      (hostId === LOCAL_EXECUTION_HOST_ID
        ? scopes.find(({ repoInScope }) => repoInScope(repoId))?.destinationHostId
        : undefined) ?? hostId
  }
}

/** Saved windows as they reopen after a move whose own rewrite of them never reached the disk. */
export function withWslMovedWindowItems<T extends PersistedOwnershipWindowRecord>(
  records: readonly T[],
  userDataPath: string
): readonly T[] {
  const remap = wslMovedWindowItems(userDataPath)
  const decoded = records.map((record) => ({
    record,
    payload: decodeWindowOwnershipPayload(record.payload)
  }))
  const holders = remappedItemHolders(
    decoded.map(({ record, payload }) => ({
      windowKey: record.windowKey,
      claims: payload?.claims ?? []
    })),
    remap
  )
  return decoded.map(({ record, payload }) => {
    const remapped =
      payload &&
      remapWindowPayload(payload, remap, (item) => holders.get(item) === record.windowKey)
    return remapped?.changed
      ? { ...record, payload: encodeWindowOwnershipPayload(remapped.payload) }
      : record
  })
}
