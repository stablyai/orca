import { ORCAD_UPDATE_TERMINALS_RUNNING_CODE } from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  ORCAD_HOST_NEWER_DEFERRAL_CODE,
  type WslHostDeferredUpdate
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

/**
 * The row's primary button for a deferred update. Terminals that merely run keep running across
 * a forced update (the daemon is preserved), and plain Update would defer again while agents
 * work, so that deferral offers the forced update directly.
 */
export type WslHostDeferredUpdateAction = 'update-keeping-terminals' | 'update' | null

export function wslHostDeferredUpdateAction(
  deferred: WslHostDeferredUpdate | null | undefined
): WslHostDeferredUpdateAction {
  // A newer Orca's host refuses Update; Force stays in the menu.
  if (!deferred || deferred.code === ORCAD_HOST_NEWER_DEFERRAL_CODE) {
    return null
  }
  return deferred.code === ORCAD_UPDATE_TERMINALS_RUNNING_CODE && deferred.forceable
    ? 'update-keeping-terminals'
    : 'update'
}
