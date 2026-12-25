import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isSupersededClipboardWriteError } from '@/lib/clipboard/clipboard-write-failure'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '../../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'

export async function copyMobileRelayDiagnostics(args: {
  connectionMode: MobilePairingConnectionMode
  failure: MobileRelayMintFailure
  selectedAddress: string | undefined
  isMounted: () => boolean
}): Promise<boolean> {
  try {
    const payload = {
      kind: 'mobile_pairing_relay_failure',
      preferredConnectionMode: args.connectionMode,
      failure: args.failure,
      selectedAddress: args.selectedAddress ?? null,
      at: new Date().toISOString()
    }
    await window.api.ui.writeClipboardText(JSON.stringify(payload, null, 2))
    return true
  } catch (error) {
    if (!isSupersededClipboardWriteError(error) && args.isMounted()) {
      toast.error(
        translate(
          'auto.components.settings.MobilePane.diagnosticsCopyFailed',
          'Failed to copy diagnostics'
        )
      )
    }
    return false
  }
}
