import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WslHostDeferredUpdate } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  managedServerOutcomeLabel,
  uncountedForceUpdateMessage
} from '../../runtime-environments/managed-servers/managed-server-copy'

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
    : uncountedForceUpdateMessage(t)
}
