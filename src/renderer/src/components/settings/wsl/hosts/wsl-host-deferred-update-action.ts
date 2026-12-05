import { ORCAD_UPDATE_TERMINALS_RUNNING_CODE } from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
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
export type WslHostDeferredUpdateAction = 'update-keeping-terminals' | 'update' | null

export function wslHostDeferredUpdateAction(
  deferred: WslHostDeferredUpdate | null | undefined
): WslHostDeferredUpdateAction {
  // A newer Orca's host refuses Update; Force stays in the menu.
  if (!deferred || deferred.code === ORCAD_HOST_NEWER_DEFERRAL_CODE) {
    return null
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
  if (!action || !deferred) {
    return null
  }
  return action === 'update-keeping-terminals'
    ? {
        intent: 'update',
        pastLiveTerminals: { incumbentVersion: deferred.incumbentVersion ?? null }
      }
    : { intent: 'update' }
}
