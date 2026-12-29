import { Link2, Loader2 } from 'lucide-react'
import { Button } from '../../../ui/button'
import { RuntimePairingCustomAddressField } from './RuntimePairingCustomAddressField'
import { RuntimePairingIntentPicker } from './RuntimePairingIntentPicker'
import { RuntimePairingInterfacePicker } from './RuntimePairingInterfacePicker'
import { parseServerShareAddress } from '#shared/remote-runtime/pairing/server-share-address'
import { GeneratedUrlRow, UnavailableUrlRow } from './RuntimePairingGeneratedUrlRows'
import {
  runtimePairingReachForIntent,
  type RuntimePairingIntent,
  type RuntimePairingInterface
} from './runtime-pairing-link-state'
import type { RuntimePairingReach } from '#shared/remote-runtime/pairing/runtime-pairing-reach'
import type { RuntimePairingLinkExpiry } from './use-runtime-pairing-link-expiry'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

type RuntimePairingGeneratorFormProps = {
  intent: RuntimePairingIntent
  loopbackAddress: string
  networkInterfaces: (RuntimePairingInterface & { tailscale?: boolean })[]
  disconnectedInterface: RuntimePairingInterface | null
  selectedAddress: string
  refreshingNetworkInterfaces: boolean
  isGeneratingPairing: boolean
  webClientUrl: string | null
  runtimePairingUrl: string | null
  copiedTarget: 'web' | 'pairing' | null
  generatedAddress: string | null
  generatedReach: RuntimePairingReach | null
  grantRemoved: boolean
  linkUsedUp: boolean
  linkExpiry: RuntimePairingLinkExpiry
  onIntentChange: (intent: RuntimePairingIntent) => void
  onSelectedAddressChange: (address: string) => void
  onRefreshNetworkInterfaces: () => void
  onGenerate: () => void
  onCopy: (target: 'web' | 'pairing', value: string) => void
}

export function RuntimePairingGeneratorForm({
  intent,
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
  generatedReach,
  grantRemoved,
  linkUsedUp,
  linkExpiry,
  onIntentChange,
  onSelectedAddressChange,
  onRefreshNetworkInterfaces,
  onGenerate,
  onCopy
}: RuntimePairingGeneratorFormProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  // Why: a custom 127.0.0.1 link is open to the network, so the address alone can't tell it from a local-only one.
  const generatedIsCurrent =
    generatedAddress === selectedAddress && generatedReach === runtimePairingReachForIntent(intent)
  // Why: while the chosen interface is disconnected, its alert already says what to do.
  const staleGeneratedLink =
    generatedAddress !== null && !generatedIsCurrent && !grantRemoved && !disconnectedInterface
  const showLink =
    generatedIsCurrent && !grantRemoved && !linkUsedUp && linkExpiry?.kind !== 'expired'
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
        <RuntimePairingIntentPicker intent={intent} onIntentChange={onIntentChange} />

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
                'This link only works in a browser or Orca client running on this computer.'
              )}
            </p>
            <div className="mt-2 font-mono">{loopbackAddress}</div>
          </div>
        ) : intent === 'custom' ? (
          <RuntimePairingCustomAddressField
            address={selectedAddress}
            invalid={customAddressInvalid}
            onAddressChange={onSelectedAddressChange}
          />
        ) : (
          <RuntimePairingInterfacePicker
            networkInterfaces={networkInterfaces}
            disconnectedInterface={disconnectedInterface}
            selectedAddress={selectedAddress}
            refreshing={refreshingNetworkInterfaces}
            onSelectedAddressChange={onSelectedAddressChange}
            onRefresh={onRefreshNetworkInterfaces}
          />
        )}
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
            'Browser link unavailable in this build. The pairing URL still works for Orca clients.'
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
            'Paste this into Add server on the other Orca.'
          )}
          value={runtimePairingUrl}
          copied={copiedTarget === 'pairing'}
          onCopy={() => onCopy('pairing', runtimePairingUrl)}
        />
      ) : null}

      {generatedIsCurrent && linkUsedUp ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RuntimePairingUrlGenerator.linkUsedUp',
            'This link has been used. Create a new one for another device.'
          )}
        </p>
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
