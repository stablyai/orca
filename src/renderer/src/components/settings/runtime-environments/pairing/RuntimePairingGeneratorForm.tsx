import { Link2, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { ToggleGroup, ToggleGroupItem } from '../../../ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { describeNetworkAddress } from './network-address-label'
import { AddressPicker, type AddressOption } from '../../../network/AddressPicker'
import { parseServerShareAddress } from '../../../../../../shared/network/server-share-address'
import { GeneratedUrlRow, UnavailableUrlRow } from './RuntimePairingGeneratedUrlRows'
import type { RuntimePairingIntent, RuntimePairingInterface } from './runtime-pairing-link-state'
import type { RuntimePairingLinkExpiry } from './use-runtime-pairing-link-expiry'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import type { RuntimeAccessMode } from '../../../../../../shared/remote-runtime/pairing/runtime-access-mode'
import { RuntimePairingAccessField } from './RuntimeAccessModeToggle'

type RuntimePairingGeneratorFormProps = {
  intent: RuntimePairingIntent
  access: RuntimeAccessMode
  loopbackAddress: string
  networkInterfaces: RuntimePairingInterface[]
  disconnectedInterface: RuntimePairingInterface | null
  selectedAddress: string
  refreshingNetworkInterfaces: boolean
  isGeneratingPairing: boolean
  webClientUrl: string | null
  runtimePairingUrl: string | null
  copiedTarget: 'web' | 'pairing' | null
  generatedAddress: string | null
  grantRemoved: boolean
  linkExpiry: RuntimePairingLinkExpiry
  onIntentChange: (intent: RuntimePairingIntent) => void
  onAccessChange: (access: RuntimeAccessMode) => void
  onSelectedAddressChange: (address: string) => void
  onRefreshNetworkInterfaces: () => void
  onGenerate: () => void
  onCopy: (target: 'web' | 'pairing', value: string) => void
}

export function RuntimePairingGeneratorForm({
  intent,
  access,
  loopbackAddress,
  networkInterfaces,
  disconnectedInterface,
  selectedAddress,
  refreshingNetworkInterfaces,
  isGeneratingPairing,
  webClientUrl,
  runtimePairingUrl,
  copiedTarget,
  generatedAddress,
  grantRemoved,
  linkExpiry,
  onIntentChange,
  onAccessChange,
  onSelectedAddressChange,
  onRefreshNetworkInterfaces,
  onGenerate,
  onCopy
}: RuntimePairingGeneratorFormProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const listedInterfaces = disconnectedInterface
    ? [...networkInterfaces, disconnectedInterface]
    : networkInterfaces
  const options: AddressOption[] = listedInterfaces.map((networkInterface) => ({
    value: networkInterface.address,
    label: describeNetworkAddress(networkInterface.name, networkInterface.address, t)
  }))
  const intentOptions: { value: RuntimePairingIntent; label: string; description: string }[] = [
    {
      value: 'another',
      label: t(
        'auto.components.settings.RuntimePairingUrlGenerator.anotherDevice',
        'Another device'
      ),
      description: t(
        'auto.components.settings.RuntimePairingUrlGenerator.anotherDeviceHelp',
        'Tailscale, LAN, or another reachable address'
      )
    },
    {
      value: 'local',
      label: t('auto.components.settings.RuntimePairingUrlGenerator.thisComputer', 'This computer'),
      description: t(
        'auto.components.settings.RuntimePairingUrlGenerator.localOnlyHelp',
        'A browser or Topo client on this computer'
      )
    },
    {
      value: 'custom',
      label: t(
        'auto.components.settings.RuntimePairingUrlGenerator.customAddress',
        'Custom address'
      ),
      description: t(
        'auto.components.settings.RuntimePairingUrlGenerator.customAddressHelp',
        'SSH tunnel, reverse proxy, or custom hostname'
      )
    }
  ]
  const generatedIsCurrent = generatedAddress === selectedAddress
  // Why: while the chosen interface is disconnected, its alert already says what to do.
  const staleGeneratedLink =
    generatedAddress !== null && !generatedIsCurrent && !grantRemoved && !disconnectedInterface
  const showLink = generatedIsCurrent && !grantRemoved && linkExpiry?.kind !== 'expired'
  const customAddressResult =
    intent === 'custom' ? parseServerShareAddress(selectedAddress) : { ok: true as const }
  const customAddressInvalid = selectedAddress !== '' && !customAddressResult.ok
  const canGenerate =
    selectedAddress !== '' &&
    (intent !== 'another' ||
      networkInterfaces.some((networkInterface) => networkInterface.address === selectedAddress)) &&
    (intent !== 'custom' || customAddressResult.ok)

  return (
    <>
      <div className="space-y-3">
        <div className="space-y-2">
          <div id="runtime-pairing-intent-label" className="text-sm font-medium">
            {t(
              'auto.components.settings.RuntimePairingUrlGenerator.whoOpens',
              'Who will open the link'
            )}
          </div>
          <ToggleGroup
            type="single"
            variant="segmented"
            size="sm"
            spacing={1}
            className="w-full"
            aria-labelledby="runtime-pairing-intent-label"
            value={intent}
            onValueChange={(value) => {
              const next = intentOptions.find((option) => option.value === value)
              if (next) {
                onIntentChange(next.value)
              }
            }}
          >
            {intentOptions.map((option) => (
              <ToggleGroupItem key={option.value} value={option.value} className="flex-1">
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <p className="text-xs text-muted-foreground">
            {intentOptions.find((option) => option.value === intent)?.description}
          </p>
        </div>

        {intent === 'local' ? (
          <div className="rounded-md border border-border/60 bg-muted/30 p-3 text-xs">
            <div className="font-medium">
              {t(
                'auto.components.settings.RuntimePairingUrlGenerator.localLink',
                'Local-only link'
              )}
            </div>
            <p className="mt-1 text-muted-foreground">
              {t(
                'auto.components.settings.RuntimePairingUrlGenerator.localLinkHelp',
                'This link only works in a browser or Topo client running on this computer.'
              )}
            </p>
            <div className="mt-2 font-mono">{loopbackAddress}</div>
          </div>
        ) : intent === 'custom' ? (
          <div className="space-y-1">
            <Label htmlFor="runtime-pairing-custom-address">
              {t(
                'auto.components.settings.RuntimePairingUrlGenerator.custom-title',
                'Custom connection address'
              )}
            </Label>
            <Input
              id="runtime-pairing-custom-address"
              value={selectedAddress}
              onChange={(event) => onSelectedAddressChange(event.target.value)}
              placeholder={t(
                'auto.components.settings.RuntimePairingUrlGenerator.45cf476df3',
                'host, host:port, or wss://host/path'
              )}
              className="font-mono"
              aria-invalid={customAddressInvalid}
              aria-describedby="runtime-pairing-custom-address-help"
              autoFocus
            />
            <p
              id="runtime-pairing-custom-address-help"
              className={
                customAddressInvalid ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'
              }
            >
              {customAddressInvalid
                ? t(
                    'auto.components.settings.RuntimePairingUrlGenerator.customInvalid',
                    'Enter a valid host, host:port, IPv6 address, or ws(s):// URL.'
                  )
                : t(
                    'auto.components.settings.RuntimePairingUrlGenerator.custom-hint',
                    'Enter a host, host:port, or a ws(s):// URL.'
                  )}
            </p>
          </div>
        ) : (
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
                    onClick={onRefreshNetworkInterfaces}
                    disabled={refreshingNetworkInterfaces}
                    aria-label={t(
                      'auto.components.settings.RuntimePairingUrlGenerator.360c548cf3',
                      'Refresh connection addresses'
                    )}
                    className="text-muted-foreground"
                  >
                    <RefreshCw className={refreshingNetworkInterfaces ? 'animate-spin' : ''} />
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
            {intent === 'another' &&
            networkInterfaces.length === 0 &&
            !refreshingNetworkInterfaces ? (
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
        )}
        <RuntimePairingAccessField access={access} onAccessChange={onAccessChange} />
        {staleGeneratedLink && selectedAddress !== '' ? (
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
            {t(
              'auto.components.settings.RuntimePairingUrlGenerator.staleAddressCreate',
              'The connection address changed. Create a new link for {{address}}.',
              { address: selectedAddress }
            )}
          </div>
        ) : null}
        <div className="flex items-center justify-end gap-3">
          <Button
            type="button"
            size="sm"
            className="gap-1.5"
            onClick={onGenerate}
            disabled={isGeneratingPairing || !canGenerate}
          >
            {isGeneratingPairing ? <Loader2 className="animate-spin" /> : <Link2 />}
            {t('auto.components.settings.RuntimePairingUrlGenerator.createLink', 'Create link')}
          </Button>
        </div>
      </div>

      {showLink && webClientUrl ? (
        <GeneratedUrlRow
          label={t(
            'auto.components.settings.RuntimePairingUrlGenerator.browserLinkLabel',
            'Browser link'
          )}
          description={t(
            'auto.components.settings.RuntimePairingUrlGenerator.1ca2e5194d',
            'Use this URL from a browser that can reach the selected address.'
          )}
          value={webClientUrl}
          copied={copiedTarget === 'web'}
          onCopy={() => onCopy('web', webClientUrl)}
        />
      ) : showLink && runtimePairingUrl ? (
        <UnavailableUrlRow
          label={t(
            'auto.components.settings.RuntimePairingUrlGenerator.browserLinkLabel',
            'Browser link'
          )}
          description={t(
            'auto.components.settings.RuntimePairingUrlGenerator.f7cafdc9f3',
            'Browser link unavailable in this build. The pairing URL still works for Topo clients.'
          )}
        />
      ) : null}

      {showLink && runtimePairingUrl ? (
        <GeneratedUrlRow
          label={t(
            'auto.components.settings.RuntimePairingUrlGenerator.accessLinkLabel',
            'Access link'
          )}
          description={t(
            'auto.components.settings.RuntimePairingUrlGenerator.accessLinkHelp',
            'Paste this into Add server on the other Topo.'
          )}
          value={runtimePairingUrl}
          copied={copiedTarget === 'pairing'}
          onCopy={() => onCopy('pairing', runtimePairingUrl)}
        />
      ) : null}

      {generatedIsCurrent &&
      runtimePairingUrl &&
      linkExpiry &&
      (!grantRemoved || linkExpiry.kind === 'expired') ? (
        <p className="text-xs text-muted-foreground">
          {linkExpiry.kind === 'expired'
            ? t('auto.components.settings.RuntimePairingUrlGenerator.linkExpired', 'Link expired')
            : t(
                'auto.components.settings.RuntimePairingUrlGenerator.unusedLinkExpires',
                'Unused link expires at {{time}}',
                {
                  time: uiDateTimeFormat({ hour: 'numeric', minute: '2-digit' }, intlLocale).format(
                    linkExpiry.at
                  )
                }
              )}
        </p>
      ) : null}
    </>
  )
}
