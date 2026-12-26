import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { readBotHostConnectorStatus, subscribeToBotChanges } from './bot-catalog-snapshot'
import { onBotsChanged } from './bots-changed-window-event'

/** Calls `readAgain` when the host's Orca sign-in may have changed: on its notices, and as its bot list
 *  turns to signed out, since an older host sends no notice when its sign-in is revoked. */
export function onBotHostSignInMayHaveChanged(
  hostId: ExecutionHostId,
  knownSignedOut: () => boolean,
  readAgain: () => void
): () => void {
  const stopNotices = onBotsChanged(readAgain, hostId, { kinds: ['settings', 'bot'] })
  let last = readBotHostConnectorStatus(hostId)
  const stopListWatch = subscribeToBotChanges(() => {
    const previous = last
    last = readBotHostConnectorStatus(hostId)
    // Only the turn: a list can say signed out for as long as the account is still signed in.
    if (last === 'signed-out' && previous !== 'signed-out' && !knownSignedOut()) {
      readAgain()
    }
  })
  return () => {
    stopNotices()
    stopListWatch()
  }
}
