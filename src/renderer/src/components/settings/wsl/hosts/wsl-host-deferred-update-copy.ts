import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WslHostDeferredUpdate } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  managedServerOutcomeLabel,
  uncountedForceUpdateMessage
} from '../../runtime-environments/managed-servers/managed-server-copy'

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
    ? t(
        'auto.components.settings.wslHosts.stoppedServer',
        'Orca’s server on this host stopped and couldn’t restart. Update to repair it; open terminals keep running.'
      )
    : managedServerOutcomeLabel({ outcome: 'deferred', code: deferred.code }, t)
  return `${version} ${why}`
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
