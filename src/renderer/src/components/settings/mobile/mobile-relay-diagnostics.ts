import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '../../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'

export async function copyMobileRelayDiagnostics(args: {
  connectionMode: MobilePairingConnectionMode
  failure: MobileRelayMintFailure
  selectedAddress: string | undefined
  isMounted: () => boolean
}): Promise<void> {
  try {
    const payload = {
      kind: 'mobile_pairing_relay_failure',
      preferredConnectionMode: args.connectionMode,
      failure: args.failure,
      selectedAddress: args.selectedAddress ?? null,
      at: new Date().toISOString()
    }
    await window.api.ui.writeClipboardText(JSON.stringify(payload, null, 2))
    if (args.isMounted()) {
      toast.success(
        translate('auto.components.settings.MobilePane.diagnosticsCopied', 'Diagnostics copied')
      )
    }
  } catch {
    if (args.isMounted()) {
      toast.error(
        translate(
          'auto.components.settings.MobilePane.diagnosticsCopyFailed',
          'Failed to copy diagnostics'
        )
      )
    }
  }
}
