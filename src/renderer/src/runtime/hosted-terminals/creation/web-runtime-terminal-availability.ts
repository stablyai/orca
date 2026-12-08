import { translate } from '../../../i18n/i18n'
import { isWebRuntimeSessionActive } from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { runtimeEnvironmentOffers } from '../../rpc/compatibility/runtime-project-scope'

/** Why no terminal or agent can start on this environment, or null when one can. */
export function webRuntimeTerminalUnavailableReason(environmentId: string | null): string | null {
  if (!environmentId || !isWebRuntimeSessionActive(environmentId)) {
    return translate(
      'auto.runtime.webRuntimeSession.remoteHostDisconnected',
      'The workspace is not connected to a remote Orca host.'
    )
  }
  if (!runtimeEnvironmentOffers(environmentId, 'session.tabs.createTerminal')) {
    return translate(
      'auto.runtime.webRuntimeSession.terminalsNotShared',
      'Terminals and agents aren’t available on a connection limited to shared projects.'
    )
  }
  return null
}
