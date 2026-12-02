import { app } from 'electron'
import { probeJournalRunChatWriterFloor } from '../../native-chat/agent-session-journal/database/journal-writer-floor-probe'
import { recoverPendingProfileProjectMoves } from '../../orca-profiles/project-transfer/profile-project-move-intent'
import { getActiveProfileStateLocation } from '../../persistence/profile-state/offline-access/profile-state-active-location'
import { handleMainProcessPreflightFailure } from '../main-process-preflight-failure'
import { isHostShuttingDown } from '../quit/host-shutdown-state'
import { quitTeardownStartGate } from '../quit/quit-teardown-start-gate'
import { assertRunChatRetirementCompatibility } from './run-chat-retirement-compatibility'

export function beginMainProcessProfilePreflight(
  userDataPath: string
): ReturnType<typeof probeJournalRunChatWriterFloor> {
  const cancellation = new AbortController()
  const cancel = (): void => cancellation.abort()
  app.once('will-quit', cancel)
  return probeJournalRunChatWriterFloor(userDataPath, cancellation.signal).finally(() => {
    app.off('will-quit', cancel)
  })
}

export async function completeMainProcessProfilePreflight(
  userDataPath: string,
  floorRead: ReturnType<typeof probeJournalRunChatWriterFloor>
): Promise<boolean> {
  try {
    await assertRunChatRetirementCompatibility(floorRead)
    // Quit admission is synchronous, even while the core teardown module is still loading.
    if (quitTeardownStartGate.hasStarted() || isHostShuttingDown()) {
      return false
    }
    // Replay moves before either profile opens so neither can see half-committed ownership.
    recoverPendingProfileProjectMoves(
      userDataPath,
      getActiveProfileStateLocation(userDataPath)?.profileId
    )
    return true
  } catch (error) {
    if (quitTeardownStartGate.hasStarted() || isHostShuttingDown()) {
      return false
    }
    console.error('[startup] Preflight failed:', error)
    handleMainProcessPreflightFailure(error)
    return false
  }
}
