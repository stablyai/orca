import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { recoverPendingProfileProjectMoves } from '../../orca-profiles/project-transfer/profile-project-move-intent'
import { getActiveProfileStateLocation } from '../../persistence/profile-state/offline-access/profile-state-active-location'
import { handleMainProcessPreflightFailure } from '../main-process-preflight-failure'
import { isHostShuttingDown } from '../quit/host-shutdown-state'
import { assertRunChatRetirementCompatibility } from './run-chat-retirement-compatibility'

export async function completeMainProcessProfilePreflight(): Promise<boolean> {
  try {
    const userDataPath = getProfileUserDataPath()
    await assertRunChatRetirementCompatibility(userDataPath)
    if (isHostShuttingDown()) {
      return false
    }
    // Replay moves before either profile opens so neither can see half-committed ownership.
    recoverPendingProfileProjectMoves(
      userDataPath,
      getActiveProfileStateLocation(userDataPath)?.profileId
    )
    return true
  } catch (error) {
    if (isHostShuttingDown()) {
      return false
    }
    console.error('[startup] Preflight failed:', error)
    handleMainProcessPreflightFailure(error)
    return false
  }
}
