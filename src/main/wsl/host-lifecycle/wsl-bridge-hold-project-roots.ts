import {
  withoutWslMovedFolderWorkspaces,
  withoutWslMovedRepos
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { Store } from '../../persistence/loading-store/store'
import { wslBridgeOfflineProjectRoots, type WslBridgeOfflineRoot } from './wsl-bridge-offline'

export type WslBridgeHoldCatalog = Pick<
  Store,
  'getRepos' | 'getFolderWorkspaces' | 'getAllWorktreeMeta'
>

/** The projects still on the bridge: a move keeps its local rows for a downgrade, hidden by its journal. */
export function wslBridgeHoldProjectRoots(store: WslBridgeHoldCatalog): WslBridgeOfflineRoot[] {
  return wslBridgeOfflineProjectRoots({
    getRepos: () => withoutWslMovedRepos(store.getRepos()),
    getFolderWorkspaces: () => withoutWslMovedFolderWorkspaces(store.getFolderWorkspaces()),
    getAllWorktreeMeta: () => store.getAllWorktreeMeta()
  })
}
