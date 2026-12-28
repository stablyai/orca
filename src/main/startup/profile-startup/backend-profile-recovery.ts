import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'
import { readProfileIndexFile } from '../../orca-profiles/profile-index-store'
import { getOrcaProfileIndexPath } from '../../orca-profiles/profile-storage-paths'
import { readPendingProfileProjectMoveIntents } from '../../orca-profiles/project-transfer/profile-project-move-record'

export function recoverProfileOnBackendLoss(
  backend: Pick<BackendSupervisor, 'stop'>,
  userDataPath: string,
  profileId: string,
  quitting: boolean,
  relaunch: (reason: 'profile-switch' | 'profile-transfer') => void
): boolean {
  let reason: 'profile-switch' | 'profile-transfer' = 'profile-switch'
  if (!quitting) {
    try {
      // Main's owned index still names the profile its windows opened.
      const index = readProfileIndexFile(getOrcaProfileIndexPath(userDataPath))
      if (!index) {
        throw new Error('Cannot verify active profile after backend exit')
      }
      if (index.activeProfileId === profileId) {
        reason = 'profile-transfer'
        const moves = readPendingProfileProjectMoveIntents(userDataPath)
        const involved = moves.some(
          (move) => move.sourceProfileId === profileId || move.targetProfileId === profileId
        )
        if (!involved) {
          return false
        }
      }
    } catch (error) {
      console.error('[orca-profiles] Cannot verify backend restart safety', error)
    }
  }
  // stop() disables retries synchronously, before the supervisor can start another writer.
  void backend.stop().catch((error) => console.error('[orca-profiles] Backend stop failed', error))
  if (!quitting) {
    try {
      relaunch(reason)
    } catch (error) {
      console.error('[orca-profiles] Recovery relaunch failed', error)
    }
  }
  return true
}
