import { classifyRemotePairingHostname } from '../../../../../../shared/remote-runtime/pairing/remote-pairing-address'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** "Tailscale · 100.x.y.z" instead of the interface name ("utun6"), which means nothing to most people. */
export function describeNetworkAddress(
  networkInterface: { name: string; address: string; tailscale?: boolean },
  t: Translate = translate
): string {
  const { name: interfaceName, address } = networkInterface
  // Why: 100.64/10 is Tailscale only on an adapter main verified; Twingate and WARP share the range.
  switch (networkInterface.tailscale ? 'tailscale' : classifyRemotePairingHostname(address)) {
    case 'tailscale':
      return t('auto.components.settings.networkAddress.tailscale', 'Tailscale · {{address}}', {
        address
      })
    case 'lan':
      return t('auto.components.settings.networkAddress.lan', 'Local network · {{address}}', {
        address
      })
    case 'loopback':
      return t('auto.components.settings.networkAddress.loopback', 'This computer · {{address}}', {
        address
      })
    case 'vpn':
    case 'public':
    case 'custom':
      return `${interfaceName} · ${address}`
  }
}
