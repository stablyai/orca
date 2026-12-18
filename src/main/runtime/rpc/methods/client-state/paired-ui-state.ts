import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import {
  omitPairingLocalUiFields,
  sharedCollapsedGroups,
  type PairedUiState
} from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { RpcContext } from '../../core'
import { isHostOwnPhone } from '../../callers/host-own-phone'

export function uiForCaller(
  state: PersistedUIState,
  context: Pick<RpcContext, 'clientKind' | 'pairedDeviceParentId'>
): PairedUiState & Pick<PersistedUIState, 'hideWorkspacesFromOtherDevices'> {
  const ui = {
    ...omitPairingLocalUiFields(state),
    collapsedGroups: sharedCollapsedGroups(state.collapsedGroups)
  }
  // Presence tells the phone this host shares the filter; older hosts omit it, preserving the phone's local value.
  return isHostOwnPhone(context)
    ? { ...ui, hideWorkspacesFromOtherDevices: state.hideWorkspacesFromOtherDevices === true }
    : ui
}
