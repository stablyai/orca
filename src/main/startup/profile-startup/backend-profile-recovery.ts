import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'
import { readProfileIndexFile } from '../../orca-profiles/profile-index-store'
import { getOrcaProfileIndexPath } from '../../orca-profiles/profile-storage-paths'
import { readPendingProfileProjectMoveIntents } from '../../orca-profiles/project-transfer/profile-project-move-record'

type Recovery = 'profile-switch' | 'profile-transfer' | 'restart-core'

export function backendLossRecovery(userDataPath: string, profileId: string): Recovery {
  try {
    // Main's owned index still names the profile its windows opened.
    const index = readProfileIndexFile(getOrcaProfileIndexPath(userDataPath))
    if (!index) {
      throw new Error('Cannot verify active profile after backend exit')
    }
    if (index.activeProfileId !== profileId) {
      return 'profile-switch'
    }
    const moves = readPendingProfileProjectMoveIntents(userDataPath)
    return moves.some(
      (move) => move.sourceProfileId === profileId || move.targetProfileId === profileId
    )
      ? 'profile-transfer'
      : 'restart-core'
  } catch (error) {
    console.error('[orca-profiles] Cannot verify backend restart safety', error)
    return 'profile-switch'
  }
}

export function createBackendProfileRecovery(
  relaunch: (reason: Exclude<Recovery, 'restart-core'>) => void
) {
  let pending: Recovery | 'relaunching' | null = null
  const recover = (
    backend: Pick<BackendSupervisor, 'stop' | 'restart'>,
    reason: Recovery
  ): void => {
    if (reason === 'restart-core') {
      pending = null
      void backend
        .restart()
        .catch((error) => console.error('[orca-profiles] Backend restart failed', error))
      return
    }
    pending = 'relaunching'
    // Keep old windows off the new writer, even if the recovery quit itself is vetoed.
    void backend
      .stop()
      .catch((error) => console.error('[orca-profiles] Backend stop failed', error))
    try {
      relaunch(reason)
    } catch (error) {
      console.error('[orca-profiles] Recovery relaunch failed', error)
    }
  }

  return {
    deferRestart: () => pending !== null,
    onLoss(backend: BackendSupervisor, reason: Recovery, quitting: boolean): boolean {
      if (!quitting && reason === 'restart-core') {
        return false
      }
      pending = reason
      if (quitting) {
        return false
      }
      recover(backend, reason)
      return true
    },
    onQuitAborted(backend: BackendSupervisor): void {
      if (pending && pending !== 'relaunching') {
        recover(backend, pending)
      }
    }
  }
}
