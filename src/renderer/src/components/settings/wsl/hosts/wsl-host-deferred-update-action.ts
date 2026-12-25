import {
  isOrcadUncountedTerminalsDeferral,
  orcadUpdateAnywayConfirmation,
  orcadUpdateConsent,
  ORCAD_UPDATE_LEGACY_CHATS_CODE,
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
  forceUpdateMessage,
  managedServerOutcomeLabel
} from '../../runtime-environments/managed-servers/managed-server-copy'

/** Only counted terminals can proceed directly. A legacy chat handoff needs confirmation. */
export type WslHostDeferredUpdateAction =
  | 'update-keeping-terminals'
  | 'confirm-legacy-chats'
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
  if (!deferred.forceable || deferred.incumbentVersion === undefined) {
    return 'update'
  }
  if (deferred.code === ORCAD_UPDATE_LEGACY_CHATS_CODE) {
    return 'confirm-legacy-chats'
  }
  if (deferred.incumbentStopped && isOrcadUncountedTerminalsDeferral(deferred.code)) {
    return 'repair-stopped-server'
  }
  return deferred.code === ORCAD_UPDATE_TERMINALS_RUNNING_CODE && deferred.countedNoChats === true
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
  if (!deferred || (action !== 'update' && action !== 'update-keeping-terminals')) {
    return null
  }
  return action === 'update-keeping-terminals'
    ? {
        intent: 'update',
        pastLiveTerminals: orcadUpdateConsent(deferred.incumbentVersion ?? null, 'counted')
      }
    : { intent: 'update' }
}

/** A stopped server may have started again since the prompt. Keep the counted checks in place. */
export function wslHostUpdateAnywayRequest(
  deferred: WslHostDeferredUpdate
): Required<WslHostDeferredUpdateRequest> {
  const confirmation = deferred.incumbentStopped
    ? 'counted'
    : (orcadUpdateAnywayConfirmation({ ...deferred, outcome: 'deferred' }) ?? 'counted')
  return {
    intent: 'update',
    pastLiveTerminals: orcadUpdateConsent(deferred.incumbentVersion ?? null, confirmation)
  }
}

// The update planner's code for a live daemon the candidate cannot attach.
const ORCAD_UPDATE_STRANDS_LIVE_TERMINALS_CODE = 'orcad_update_strands_live_terminals'

/** The row's line for a deferred update; a stopped server is not an unreachable host (#52171). */
export function wslHostDeferredUpdateLine(
  deferred: WslHostDeferredUpdate,
  t: Translate = translate,
  confirming = false
): string {
  const version = t(
    'auto.components.settings.managedServers.row.deferredVersion',
    'Update to {{version}} deferred.',
    { version: deferred.candidateVersion }
  )
  // The confirmation already shows the full warning.
  if (confirming && deferred.code === ORCAD_UPDATE_LEGACY_CHATS_CODE) {
    return version
  }
  const why = deferred.incumbentStopped
    ? stoppedServerLine(deferred, t)
    : managedServerOutcomeLabel({ ...deferred, outcome: 'deferred' }, t)
  return `${version} ${why}`
}

function stoppedServerLine(deferred: WslHostDeferredUpdate, t: Translate): string {
  if (deferred.forceable) {
    return t(
      'auto.components.settings.wslHosts.stoppedServer',
      'Orca’s server on this host stopped and couldn’t restart. Update to repair it; open terminals keep running.'
    )
  }
  // The live daemon is one the update cannot attach, so updating would cut its terminals off.
  if (deferred.code === ORCAD_UPDATE_STRANDS_LIVE_TERMINALS_CODE) {
    return t(
      'auto.components.settings.wslHosts.stoppedServerTerminalsRunning',
      'Orca’s server on this host stopped and can’t be updated while its terminals run. Close them, then update.'
    )
  }
  return t(
    'auto.components.settings.wslHosts.stoppedServerRetry',
    'Orca’s server on this host stopped and couldn’t restart. Try the update again.'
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
        'Orca’s server on this host isn’t running, so nothing runs inside it. Updating starts the new server, and terminals in the kept terminal daemon keep running.'
      )
    : forceUpdateMessage(t, wslHostUpdateAnywayRequest(deferred).pastLiveTerminals)
}
