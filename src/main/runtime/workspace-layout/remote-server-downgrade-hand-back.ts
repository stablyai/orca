// Hands a downgraded server's tabs and unsaved texts back to its saved session, or keeps them in their files.

import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { RemoteServerDesktopOverlayStore } from './remote-server-desktop-overlay-store'
import type { LastSeenProjectionResult } from './remote-server-last-seen-store'

/** `keepMissed` runs after the hand-back: it keeps the texts here that no open window knows of. */
export function readHandBack(
  overlay: RemoteServerDesktopOverlayStore,
  environmentId: string,
  read: () => LastSeenProjectionResult | null
): { handBack: LastSeenProjectionResult | null; keepMissed: () => void } {
  const handBack = read()
  const missed = handBack && !handBack.incomplete ? overlay.moved.takeMissed(environmentId) : null
  return missed
    ? { handBack: read(), keepMissed: () => overlay.moved.putBackMissed(environmentId, missed) }
    : { handBack, keepMissed: () => {} }
}

/** False when the server's tabs and texts must stay in their files. */
export function handBackOnDowngrade(
  overlay: Pick<RemoteServerDesktopOverlayStore, 'savedToSession'>,
  options: {
    environmentId: string
    handBack: LastSeenProjectionResult | null
    hasSaved: boolean
    onHandBackToStore?: (hostId: ExecutionHostId, session: WorkspaceSessionState) => void
  }
): boolean {
  const { environmentId, handBack, hasSaved, onHandBackToStore } = options
  if (handBack?.incomplete) {
    console.warn(
      `[pure-client-partitions] skipping downgrade handback for ${environmentId}: last-seen projection is incomplete`
    )
  } else if (handBack && onHandBackToStore) {
    onHandBackToStore(toRuntimeExecutionHostId(environmentId), handBack.session)
    return true
  } else if (!hasSaved) {
    return true
  }
  overlay.savedToSession.onKept(environmentId)
  return false
}

/** `isHandedBack`: texts still in an unreadable file were not handed back, so they wait there. */
export function removeOverlayTexts(
  overlay: Pick<RemoteServerDesktopOverlayStore, 'remove' | 'savedToSession'>,
  environmentId: string,
  isHandedBack: boolean
): void {
  overlay.remove(environmentId, isHandedBack)
  if (isHandedBack) {
    overlay.savedToSession.noteSessionNewer(environmentId)
  }
}
