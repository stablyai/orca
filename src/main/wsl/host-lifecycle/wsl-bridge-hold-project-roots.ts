import {
  withoutWslMovedFolderWorkspaces,
  withoutWslMovedRepos
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { WslMoveRowRef } from '#shared/wsl-move/wsl-move-driver-types'
import type { Store } from '../../persistence/loading-store/store'
import { wslBridgeOfflineProjectRoots, type WslBridgeOfflineRoot } from './wsl-bridge-offline'

export type WslBridgeHoldCatalog = Pick<
  Store,
  'getRepos' | 'getFolderWorkspaces' | 'getAllWorktreeMeta'
>

/**
 * The projects still on the bridge, other than `except`: a move keeps its local rows for a downgrade,
 * hidden by its journal.
 */
export function wslBridgeHoldProjectRoots(
  store: WslBridgeHoldCatalog,
  except: readonly WslMoveRowRef[] = []
): WslBridgeOfflineRoot[] {
  const skips = (kind: WslMoveRowRef['kind'], id: string): boolean =>
    except.some((ref) => ref.kind === kind && ref.id === id)
  return wslBridgeOfflineProjectRoots({
    getRepos: () => withoutWslMovedRepos(store.getRepos()).filter(({ id }) => !skips('repo', id)),
    getFolderWorkspaces: () =>
      withoutWslMovedFolderWorkspaces(store.getFolderWorkspaces()).filter(
        ({ id }) => !skips('folder', id)
      ),
    getAllWorktreeMeta: () => store.getAllWorktreeMeta()
  })
}
