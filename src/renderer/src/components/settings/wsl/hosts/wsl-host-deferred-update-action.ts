import {
  isOrcadUncountedTerminalsDeferral,
  ORCAD_UPDATE_TERMINALS_RUNNING_CODE
} from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  ORCAD_HOST_NEWER_DEFERRAL_CODE,
  type WslHostDeferredUpdate,
  type WslHostPastLiveTerminals
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  managedServerOutcomeLabel,
  uncountedForceUpdateMessage
} from '../../runtime-environments/managed-servers/managed-server-copy'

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

// The update planner's code for a live daemon the candidate cannot attach.
const ORCAD_UPDATE_STRANDS_LIVE_TERMINALS_CODE = 'orcad_update_strands_live_terminals'

/** The row's line for a deferred update; a stopped server is not an unreachable host (#52171). */
export function wslHostDeferredUpdateLine(
  deferred: WslHostDeferredUpdate,
  t: Translate = translate
): string {
  const version = t(
    'auto.components.settings.managedServers.row.deferredVersion',
    'Update to {{version}} deferred.',
    { version: deferred.candidateVersion }
  )
  const why = deferred.incumbentStopped
    ? stoppedServerLine(deferred, t)
    : managedServerOutcomeLabel({ outcome: 'deferred', code: deferred.code }, t)
  return `${version} ${why}`
}

function stoppedServerLine(deferred: WslHostDeferredUpdate, t: Translate): string {
  if (deferred.forceable) {
    return t(
      'auto.components.settings.wslHosts.stoppedServer',
      'Quibo’s server on this host stopped and couldn’t restart. Update to repair it; open terminals keep running.'
    )
  }
  // The live daemon is one the update cannot attach, so updating would cut its terminals off.
  if (deferred.code === ORCAD_UPDATE_STRANDS_LIVE_TERMINALS_CODE) {
    return t(
      'auto.components.settings.wslHosts.stoppedServerTerminalsRunning',
      'Quibo’s server on this host stopped and can’t be updated while its terminals run. Close them, then update.'
    )
  }
  return t(
    'auto.components.settings.wslHosts.stoppedServerRetry',
    'Quibo’s server on this host stopped and couldn’t restart. Try the update again.'
  )
}

/** What Update anyway confirms: a stopped server ends nothing, so its terminals keep running. */
export function wslHostUpdateAnywayMessage(
  deferred: WslHostDeferredUpdate,
  t: Translate = translate
): string {
  return deferred.incumbentStopped
    ? t(
        'auto.components.settings.wslHosts.stoppedServerConfirm',
        'Quibo’s server on this host isn’t running, so nothing runs inside it. Updating starts the new server, and terminals in the kept terminal daemon keep running.'
      )
    : uncountedForceUpdateMessage(t)
}
