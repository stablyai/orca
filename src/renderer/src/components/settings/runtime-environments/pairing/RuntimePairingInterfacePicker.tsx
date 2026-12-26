import { RefreshCw } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { AddressPicker, type AddressOption } from '../../../network/AddressPicker'
import { parseServerShareAddress } from '../../../../../../shared/network/server-share-address'
import type { RuntimePairingInterface } from './runtime-pairing-link-state'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { classifyRemotePairingHostname } from '../../../../../../shared/remote-runtime/pairing/remote-pairing-address'

/** Picks one of this computer's reachable addresses for a link another device opens. */
export function RuntimePairingInterfacePicker({
  networkInterfaces,
  disconnectedInterface,
  selectedAddress,
  refreshing,
  onSelectedAddressChange,
  onRefresh
}: {
  networkInterfaces: (RuntimePairingInterface & { tailscale?: boolean })[]
  disconnectedInterface: RuntimePairingInterface | null
  selectedAddress: string
  refreshing: boolean
  onSelectedAddressChange: (address: string) => void
  onRefresh: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const listedInterfaces = disconnectedInterface
    ? [...networkInterfaces, disconnectedInterface]
    : networkInterfaces
  const options: AddressOption[] = listedInterfaces.map((networkInterface) => ({
    value: networkInterface.address,
    label: describeNetworkAddress(networkInterface, t)
  }))
  return (
    <div className="space-y-1">
      <Label id="runtime-pairing-address-label" htmlFor="runtime-pairing-address">
        {t('auto.components.settings.RuntimePairingUrlGenerator.addressLabel', 'Address')}
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        <AddressPicker
          id="runtime-pairing-address"
          // Bound short labels without stretching the card; let longer values grow before truncating.
          className="min-w-[240px] max-w-full"
          triggerAriaLabel={t(
            'auto.components.settings.RuntimePairingUrlGenerator.de77eb1b65',
            'Connection address'
          )}
          options={options}
          value={selectedAddress}
          onValueChange={(address) => {
            if (address !== disconnectedInterface?.address) {
              onSelectedAddressChange(address)
            }
          }}
          onCustomValueChange={onSelectedAddressChange}
          placeholder=""
          customInputId="runtime-pairing-custom-address"
          formatCustomLabel={(address) =>
            t(
              'auto.components.settings.RuntimePairingUrlGenerator.custom-option',
              '{{address}} (custom)',
              { address }
            )
          }
          addCustomLabel={t(
            'auto.components.settings.RuntimePairingUrlGenerator.add-custom',
            'Use custom address…'
          )}
          validateCustom={parseServerShareAddress}
          customDialogCopy={{
            title: t(
              'auto.components.settings.RuntimePairingUrlGenerator.custom-title',
              'Custom connection address'
            ),
            description: t(
              'auto.components.settings.RuntimePairingUrlGenerator.custom-description',
              'Enter a reachable LAN or Tailscale address or a full ws(s):// URL.'
            ),
            inputLabel: t(
              'auto.components.settings.RuntimePairingUrlGenerator.4531ea3158',
              'Custom address'
            ),
            placeholder: t(
              'auto.components.settings.RuntimePairingUrlGenerator.45cf476df3',
              'host, host:port, or wss://host/path'
            ),
            hint: t(
              'auto.components.settings.RuntimePairingUrlGenerator.custom-hint',
              'Enter a host, host:port, or a ws(s):// URL.'
            ),
            cancel: t(
              'auto.components.settings.RuntimePairingUrlGenerator.custom-cancel',
              'Cancel'
            ),
            confirm: t(
              'auto.components.settings.RuntimePairingUrlGenerator.custom-use',
              'Use address'
            )
          }}
        />
        {/* Refresh shared Mobile interfaces because VPN/tailnet addresses can appear after opening Settings. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={onRefresh}
              disabled={refreshing}
              aria-label={t(
                'auto.components.settings.RuntimePairingUrlGenerator.360c548cf3',
                'Refresh connection addresses'
              )}
              className="text-muted-foreground"
            >
              <RefreshCw className={refreshing ? 'animate-spin' : ''} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t(
              'auto.components.settings.RuntimePairingUrlGenerator.360c548cf3',
              'Refresh connection addresses'
            )}
          </TooltipContent>
        </Tooltip>
      </div>
      {networkInterfaces.length === 0 && !refreshing ? (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'auto.components.settings.RuntimePairingUrlGenerator.noExternalAddress',
            'No address for another device was found. Connect this computer to a LAN or Tailscale, refresh, or choose Custom address.'
          )}
        </p>
      ) : null}
      {disconnectedInterface ? (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'auto.components.settings.RuntimePairingUrlGenerator.interfaceDisconnected',
            '{{address}} is disconnected. Reconnect it and refresh, or choose another address to create a link.',
            { address: disconnectedInterface.address }
          )}
        </p>
      ) : null}
    </div>
  )
}

/** "Tailscale · 100.x.y.z" instead of the interface name ("utun6"), which means nothing to most people. */
function describeNetworkAddress(
  networkInterface: { name: string; address: string; tailscale?: boolean },
  t: Translate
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
