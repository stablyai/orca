// What a window reads for a paired server: its last-seen tabs, else the saved session, each with this desktop's unsaved texts.

import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { RemoteServerDesktopOverlayStore } from './remote-server-desktop-overlay-store'
import {
  mergeDesktopOverlayIntoSession,
  projectLastSeenWorkspaceSessionResult,
  type LastSeenProjectionResult,
  type RemoteServerLastSeenStore
} from './remote-server-last-seen-store'

export function readLastSeenSessionOf(
  environmentId: string,
  lastSeen: Pick<RemoteServerLastSeenStore, 'get'>,
  overlay: Pick<RemoteServerDesktopOverlayStore, 'getMerged' | 'getMergedBeforeSettle'>,
  readSaved: () => WorkspaceSessionState | null | undefined,
  ensureOverlayMigrated: () => void
): LastSeenProjectionResult | null {
  const workspaces = lastSeen.get(environmentId)
  if (workspaces) {
    ensureOverlayMigrated()
    return projectLastSeenWorkspaceSessionResult(
      environmentId,
      workspaces,
      overlay.getMerged(environmentId)
    )
  }
  const saved = readSaved()
  const texts = saved && overlay.getMergedBeforeSettle(environmentId, saved)
  return texts && saved
    ? { session: mergeDesktopOverlayIntoSession(environmentId, saved, texts), incomplete: false }
    : null
}
