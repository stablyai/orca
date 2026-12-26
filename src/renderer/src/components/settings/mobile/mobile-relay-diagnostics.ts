import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '../../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'

export async function copyMobileRelayDiagnostics(args: {
  connectionMode: MobilePairingConnectionMode
  failure: MobileRelayMintFailure
  selectedAddress: string | undefined
  isMounted: () => boolean
}): Promise<boolean> {
  const payload = {
    kind: 'mobile_pairing_relay_failure',
    preferredConnectionMode: args.connectionMode,
    failure: args.failure,
    selectedAddress: args.selectedAddress ?? null,
    at: new Date().toISOString()
  }
  if (!args.isMounted()) {
    return false
  }
  return copyClipboardText({
    text: JSON.stringify(payload, null, 2),
    failureMessage: translate(
      'auto.components.settings.MobilePane.diagnosticsCopyFailed',
      'Failed to copy diagnostics'
    )
  })
}
