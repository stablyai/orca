import { app } from 'electron'
import { setWslHostWorktreeListingListener } from '../../host-repo-catalog-snapshot/wsl-host-worktree-listing-observer'
import type { Store } from '../../persistence/loading-store/store'
import { handOverStayingWorkspaces } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-staying-hand-over'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { errorMessage } from '../../../shared/errors/error-message'
import { callRuntimeEnvironment } from '../runtime-environments/requests/runtime-environment-transport-routing'

const SET_NAME_TIMEOUT_MS = 15_000

export function registerWslMoveStayingHandOver(store: Store, runtime: OrcaRuntimeService): void {
  const userDataPath = app.getPath('userData')
  setWslHostWorktreeListingListener((listing) => {
    handOverStayingWorkspaces(
      {
        userDataPath,
        profile: store,
        overlay: runtime.remoteServerLayouts.partitions.overlay,
        setHostName: async (environmentId, worktreeId, displayName) => {
          const response = await callRuntimeEnvironment(
            userDataPath,
            environmentId,
            'worktree.set',
            { worktree: `id:${worktreeId}`, displayName },
            SET_NAME_TIMEOUT_MS,
            undefined,
            undefined,
            { background: true, preparation: { wslStart: 'never', background: true } }
          )
          if (!response.ok) {
            throw new Error(response.error.message)
          }
        }
      },
      listing
    ).catch((error: unknown) =>
      console.warn('[wsl-move] Could not read what stayed here:', errorMessage(error))
    )
  })
}
