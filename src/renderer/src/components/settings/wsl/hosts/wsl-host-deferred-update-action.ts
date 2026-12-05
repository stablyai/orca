import {
  isOrcadUncountedTerminalsDeferral,
  ORCAD_UPDATE_TERMINALS_RUNNING_CODE
} from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  ORCAD_HOST_NEWER_DEFERRAL_CODE,
  type WslHostDeferredUpdate,
  type WslHostPastLiveTerminals
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

/**
 * The row's primary button for a deferred update. Counted terminals keep running across the
 * restart (the old server's stop leaves their daemon alone), and plain Update would defer again
 * while agents work, so that deferral offers an Update that passes them. Running chats defer
 * under another code, so they never get this button.
 */
export type WslHostDeferredUpdateAction =
  | 'update-keeping-terminals'
  /** The server stopped and could not restart; plain Update defers again, so it opens the Update anyway confirm (#52171). */
  | 'repair-stopped-server'
  | 'update'
  | null

export function wslHostDeferredUpdateAction(
  deferred: WslHostDeferredUpdate | null | undefined
): WslHostDeferredUpdateAction {
  // A newer Orca's host refuses Update; Force stays in the menu.
  if (!deferred || deferred.code === ORCAD_HOST_NEWER_DEFERRAL_CODE) {
    return null
  }
  if (
    deferred.incumbentStopped &&
    deferred.forceable &&
    deferred.incumbentVersion !== undefined &&
    isOrcadUncountedTerminalsDeferral(deferred.code)
  ) {
    return 'repair-stopped-server'
  }
  // Older mains omit the incumbent, and passing terminals is pinned to it. An uncounted chat
  // census would only defer again, so it keeps plain Update.
  return deferred.code === ORCAD_UPDATE_TERMINALS_RUNNING_CODE &&
    deferred.forceable &&
    deferred.incumbentVersion !== undefined &&
    deferred.countedNoChats === true
    ? 'update-keeping-terminals'
    : 'update'
}

export type WslHostDeferredUpdateRequest = {
  intent: 'update'
  pastLiveTerminals?: WslHostPastLiveTerminals
}

/** Always an Update, so its admission keeps refusing a newer Orca's host; never Force. */
export function wslHostDeferredUpdateRequest(
  deferred: WslHostDeferredUpdate | null | undefined
): WslHostDeferredUpdateRequest | null {
  const action = wslHostDeferredUpdateAction(deferred)
  // The stopped-server repair is confirmed first, so it has no direct request.
  if (!action || !deferred || action === 'repair-stopped-server') {
    return null
  }
  return action === 'update-keeping-terminals'
    ? {
        intent: 'update',
        pastLiveTerminals: { incumbentVersion: deferred.incumbentVersion ?? null }
      }
    : { intent: 'update' }
}

/**
 * Update anyway's request, pinned to the deferred build. Over a stopped server it passes only
 * live terminals: the fresh census passes that only while the server is still stopped, and a
 * server alive again keeps its chat and in-process holds. Elsewhere it passes the uncounted census.
 */
export function wslHostUpdateAnywayRequest(
  deferred: WslHostDeferredUpdate
): Required<WslHostDeferredUpdateRequest> {
  const incumbentVersion = deferred.incumbentVersion ?? null
  return {
    intent: 'update',
    pastLiveTerminals: deferred.incumbentStopped
      ? { incumbentVersion }
      : { incumbentVersion, uncounted: true }
  }
}
