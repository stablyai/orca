import type { RuntimeHostBlockedReason } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { relayedPairingRefusal } from '../../../../shared/remote-runtime/relay/relayed-pairing-refusal'
import type { RuntimeRpcFailure } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { englishTranslate } from '../../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../../runtime/construction/runtime-desktop-surface'

// The status bar's own words for it, so both places say the same.
export function relayedWslPairingRefusal(
  reason: RuntimeHostBlockedReason | undefined
): RuntimeRpcFailure['error'] {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const [summary, explanation] =
    reason === 'server-replaced'
      ? [
          translate(
            'auto.components.status.bar.RuntimeHostStatusRow.server_replaced_summary',
            'This host now runs a different Orca server than the one this computer paired with'
          ),
          translate(
            'auto.components.status.bar.RuntimeHostStatusRow.server_replaced_explanation',
            'Orca connects to the host as a different SSH user, or its server was reinstalled. In Settings › Remote Orca Servers, open the ⋯ menu on this server and choose Forget…, then connect the SSH host to pair with its current server.'
          )
        ]
      : [
          translate(
            'auto.components.status.bar.RuntimeHostStatusRow.access_revoked_summary',
            'This server revoked access for this computer'
          ),
          translate(
            'auto.components.status.bar.RuntimeHostStatusRow.access_revoked_explanation',
            'Re-pair with a new pairing link from the server to reconnect.'
          )
        ]
  return relayedPairingRefusal(`${summary}. ${explanation}`)
}
