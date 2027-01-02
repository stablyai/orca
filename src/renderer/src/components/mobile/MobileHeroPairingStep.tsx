import { toast } from 'sonner'
import { useEffect, useRef, useState } from 'react'
import { Trans } from 'react-i18next'
import { ChevronDown, CircleAlert, Check, Copy, RefreshCw } from 'lucide-react'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { cn } from '../../lib/class-names'
import { Button } from '../ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible'
import type { PairingNetworkInterface } from '#shared/remote-runtime/pairing/pairing-address-auto-selection'
import { NetworkInterfacePicker } from './NetworkInterfacePicker'
import { MobilePairingConnectionOptions } from './pairing/MobilePairingConnectionOptions'
import { RelayCellLine, relayCellLabel } from './pairing/RelayCellLine'
import { MachineNameField } from '../machine-identity/MachineNameField'
import { MobilePairingLocalPathSwitch } from './MobilePairingLocalPathSwitch'
import { useMobilePairingRelayLocalPath } from './use-mobile-pairing-relay-local-path'
import { MobileRelayMintFailureNotice } from './mobile-relay-mint-failure-notice'
import { WindowsFirewallNotice } from './WindowsFirewallNotice'
import { PAIRING_QR_QUIET_ZONE_PX } from '#shared/remote-runtime/pairing/mobile-pairing-qr'
import type { MobilePairingConnectionMode } from '#shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import { i18n, translate } from '@/i18n/i18n'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useMobileRelayStatus } from './use-mobile-relay-status'
import { usePhoneSignInEmail } from './use-phone-sign-in-email'

/** Why: one full sentence per device kind so translators own word order and punctuation. */
function pairDeviceHeading(t: Translate = translate): string {
  const ua = navigator.userAgent
  if (ua.includes('Mac')) {
    return t('auto.components.mobile.MobileHero.pairThisMac', 'Pair this Mac.')
  }
  if (ua.includes('Windows')) {
    return t('auto.components.mobile.MobileHero.pairThisPc', 'Pair this PC.')
  }
  return t('auto.components.mobile.MobileHero.pairThisComputer', 'Pair this computer.')
}

function emptyPairingQrMessage(
  args: {
    relayMintFailure: MobileRelayMintFailure | null
    canGeneratePairing: boolean
    connectionMode: MobilePairingConnectionMode
    pairingQrError: boolean
    pairingUrl: string | null
  },
  t: Translate = translate
): string {
  if (args.relayMintFailure != null) {
    return t('auto.components.mobile.MobileHero.noRelayCode', 'No pairing code available')
  }
  if (!args.canGeneratePairing && args.connectionMode === 'automatic') {
    return t(
      'auto.components.mobile.MobileHero.qrSignInRequired',
      'Sign in to create a Relay pairing code'
    )
  }
  if (args.pairingQrError && args.pairingUrl != null) {
    return t(
      'auto.components.mobile.MobileHero.qrRenderFailed',
      'QR couldn’t be rendered. Copy the pairing code instead.'
    )
  }
  if (!args.canGeneratePairing) {
    return t('auto.components.mobile.MobileHero.noPairingCode', 'No pairing code available')
  }
  return t(
    'auto.components.mobile.MobileHero.qrGeneratePrompt',
    'Generate a pairing code to continue'
  )
}

const MAX_ENLARGED_QR_PX = 256

/** A short code is drawn at 3px per square instead of its 2px: still whole pixels (#15058), easier to scan. */
function pairingQrLayout(
  size: number
): React.CSSProperties &
  Record<'--mp-pairing-qr-image-size' | '--mp-pairing-qr-quiet-zone', string> {
  const scale = size * 1.5 <= MAX_ENLARGED_QR_PX ? 1.5 : 1
  return {
    '--mp-pairing-qr-image-size': `${size * scale}px`,
    '--mp-pairing-qr-quiet-zone': `${PAIRING_QR_QUIET_ZONE_PX * scale}px`
  }
}

export function MobileHeroPairingStep({
  pairQrDataUrl,
  pairQrSize = null,
  pairingUrl,
  pairingEndpoint = null,
  pairingQrError,
  relayMintFailure,
  onUseLan,
  onRetryRelay,
  onCopyRelayDiagnostics,
  pairLoading,
  connectionMode,
  onConnectionModeChange,
  onRegeneratePairing,
  canGeneratePairing,
  networkInterfaces,
  customAddresses,
  selectedAddress,
  selectedAddressIsCustom,
  onSelectedAddressChange,
  onCustomAddressSelect,
  onCustomAddressRemove,
  beforeCustomAddressChange,
  onRefreshNetworkInterfaces,
  refreshingNetworkInterfaces
}: {
  pairQrDataUrl: string | null
  pairQrSize?: number | null
  pairingUrl: string | null
  /** Direct endpoint the minted code advertises; null when it pairs over Relay alone. */
  pairingEndpoint?: string | null
  pairingQrError: boolean
  relayMintFailure: MobileRelayMintFailure | null
  onUseLan: () => void
  onRetryRelay: () => void
  onCopyRelayDiagnostics: () => Promise<boolean>
  pairLoading: boolean
  connectionMode: MobilePairingConnectionMode
  onConnectionModeChange: (mode: MobilePairingConnectionMode) => void
  onRegeneratePairing: () => void
  canGeneratePairing: boolean
  networkInterfaces: readonly PairingNetworkInterface[]
  customAddresses: readonly string[]
  selectedAddress: string | undefined
  selectedAddressIsCustom: boolean
  onSelectedAddressChange: (address: string) => void
  onCustomAddressSelect: (address: string) => void
  onCustomAddressRemove: (address: string) => void
  beforeCustomAddressChange: (address: string) => Promise<boolean>
  onRefreshNetworkInterfaces: () => void
  refreshingNetworkInterfaces: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { copyText, status: copyStatus } = useClipboardTextCopyFeedback(pairingUrl ?? '', {
    onCopyError: (error) => {
      console.error('writeClipboardText failed', error)
      toast.error(t('auto.components.mobile.MobilePage.6a66e38943', 'Failed to copy pairing code'))
    }
  })
  const CopyIcon = copyStatus === 'copied' ? Check : Copy
  const copyPairingCode = async (): Promise<void> => {
    if (!(await copyText())) {
      return
    }
    toast.success(t('auto.components.mobile.MobilePage.3c1f7168bb', 'Pairing code copied'), {
      description: t(
        'auto.components.mobile.MobileHero.pasteOnPhone',
        'In Orca Mobile, tap “Paste code”.'
      )
    })
  }

  const pairingLayoutStyle = pairQrSize == null ? undefined : pairingQrLayout(pairQrSize)
  const copyPairingCodeRef = useRef<HTMLButtonElement | null>(null)
  const pairingWasReadyRef = useRef(pairingUrl != null && !pairLoading)
  const usingRelay = connectionMode === 'automatic'
  const advertisesLocalPath = useMobilePairingRelayLocalPath() || !usingRelay
  const [advancedOpen, setAdvancedOpen] = useState(false)
  // A browser client has no interface list; the server it is paired to picks the address.
  const hasLocalNetwork = !isPairedWebClientWindow()
  const relayCell = relayCellLabel(useMobileRelayStatus().cellUrl)
  const showRelayCell = usingRelay && relayCell !== null
  // LAN needs a reachable address and a custom one was picked on purpose, so neither hides in Advanced.
  const networkInSight =
    hasLocalNetwork && advertisesLocalPath && (!usingRelay || selectedAddressIsCustom)
  // A browser client can edit neither the name nor the local connection.
  const showAdvanced = hasLocalNetwork || showRelayCell
  const signInEmail = usePhoneSignInEmail()
  const emptyQrMessage =
    !pairLoading && pairQrDataUrl == null
      ? emptyPairingQrMessage(
          {
            relayMintFailure,
            canGeneratePairing,
            connectionMode,
            pairingQrError,
            pairingUrl
          },
          t
        )
      : null

  useEffect(() => {
    const pairingReady = pairingUrl != null && !pairLoading
    const becameReady = !pairingWasReadyRef.current && pairingReady
    pairingWasReadyRef.current = pairingReady
    if (becameReady && document.activeElement === document.body) {
      copyPairingCodeRef.current?.focus()
    }
  }, [pairLoading, pairingUrl])

  const networkRow = (
    <div className="mp-network-row">
      <span className="mp-network-label">
        {t('auto.components.mobile.MobileHero.dfd2aa9d5d', 'Network')}
      </span>
      <NetworkInterfacePicker
        networkInterfaces={networkInterfaces}
        customAddresses={customAddresses}
        selectedAddress={selectedAddress}
        selectedAddressIsCustom={selectedAddressIsCustom}
        onSelectedAddressChange={onSelectedAddressChange}
        onCustomAddressSelect={onCustomAddressSelect}
        onCustomAddressRemove={onCustomAddressRemove}
        beforeCustomAddressChange={beforeCustomAddressChange}
        disabled={false}
        className="mp-network-select"
      />
      <button
        type="button"
        className={cn('mp-network-refresh', refreshingNetworkInterfaces && 'is-spinning')}
        onClick={onRefreshNetworkInterfaces}
        disabled={refreshingNetworkInterfaces}
        aria-label={t('auto.components.mobile.MobileHero.85067b9e06', 'Refresh network interfaces')}
        title={t('auto.components.mobile.MobileHero.85067b9e06', 'Refresh network interfaces')}
      >
        <RefreshCw className="size-3.5" />
      </button>
    </div>
  )

  return (
    <div className="mp-pairing" style={pairingLayoutStyle}>
      <div className="mp-pairing-code">
        <div className="mp-pairing-copy">
          <p className="mp-step-label">
            {t('auto.components.mobile.MobileHero.3960f5c339', 'Step 2 of 2')}
          </p>
          <h2 className="mp-h2">{pairDeviceHeading(t)}</h2>
          <p className="mp-lead-sm">
            {signInEmail ? (
              <Trans
                i18n={i18n}
                defaults={t(
                  'auto.components.mobile.MobileHero.openAppAndSignIn',
                  'Open Orca Mobile and sign in as <strong>{{email}}</strong>, or scan this code.'
                )}
                values={{ email: signInEmail }}
                components={{ strong: <strong className="wrap-anywhere" /> }}
              />
            ) : (
              t(
                'auto.components.mobile.MobileHero.scanWithApp',
                'Open Orca Mobile and scan this code.'
              )
            )}
          </p>
        </div>
        <div className="mp-pairing-qr">
          <div className="mp-qr mp-qr-large" aria-busy={pairLoading}>
            {pairQrDataUrl ? (
              <img
                src={pairQrDataUrl}
                alt={t('auto.components.mobile.MobileHero.27735e5f4e', 'Pairing QR')}
                className={cn(pairLoading && 'mp-qr-refreshing')}
              />
            ) : null}
            {pairLoading ? (
              <span className="mp-qr-loading">
                {t('auto.components.mobile.MobileHero.65b3f2e8bc', 'Generating…')}
              </span>
            ) : null}
            {emptyQrMessage != null ? (
              <span className="mp-qr-empty text-center text-xs text-muted-foreground px-3">
                {emptyQrMessage}
              </span>
            ) : null}
          </div>
          <span className="sr-only" role="status" aria-live="polite">
            {pairQrDataUrl != null && !pairLoading
              ? t('auto.components.mobile.MobileHero.pairingCodeReady', 'Pairing code ready')
              : ''}
          </span>
        </div>
        <div className="mp-pairing-actions">
          {pairingQrError ? (
            <p
              className="flex w-full min-w-0 items-start gap-1.5 text-xs text-destructive"
              role="alert"
            >
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0">
                {t(
                  'auto.components.mobile.MobileHero.pairingQrError',
                  'This pairing code couldn’t be rendered as a QR code. Copy it into Orca Mobile instead.'
                )}
              </span>
            </p>
          ) : null}
          <Button
            ref={copyPairingCodeRef}
            type="button"
            variant="link-quiet-muted"
            size="inlineInherit"
            className="whitespace-normal text-start"
            onClick={() => void copyPairingCode()}
            disabled={!pairingUrl || pairLoading}
          >
            <CopyIcon className="size-[14px]" />
            {t('auto.components.mobile.MobileHero.010dddcf27', 'Copy pairing code')}
          </Button>
          {relayMintFailure == null ? (
            <Button
              type="button"
              variant="link-quiet-muted"
              size="inlineInherit"
              className="whitespace-normal text-start"
              onClick={onRegeneratePairing}
              disabled={pairLoading || !canGeneratePairing}
            >
              <RefreshCw className="size-[14px]" />
              {pairLoading
                ? t('auto.components.mobile.MobileHero.65b3f2e8bc', 'Generating…')
                : pairQrDataUrl
                  ? t('auto.components.mobile.MobileHero.e59a252eca', 'Regenerate code')
                  : t('auto.components.mobile.MobileHero.a6cffbbb0b', 'Generate code')}
            </Button>
          ) : null}
        </div>
      </div>
      {relayMintFailure != null ? (
        <MobileRelayMintFailureNotice
          className="border-0 bg-transparent p-0"
          failure={relayMintFailure}
          onUseLan={onUseLan}
          onRetry={onRetryRelay}
          onCopyDiagnostics={onCopyRelayDiagnostics}
          compact
          busy={pairLoading}
        />
      ) : null}
      <div className="mp-pairing-connection">
        <MobilePairingConnectionOptions
          value={connectionMode}
          onChange={onConnectionModeChange}
          columns
          relayMintFailure={relayMintFailure}
          relayMintRetrying={relayMintFailure != null && pairLoading}
        />
        {networkInSight ? networkRow : null}
        <WindowsFirewallNotice
          pairingReady={pairQrDataUrl != null && pairingEndpoint != null}
          address={selectedAddress}
          usingRelay={usingRelay}
          className="border-0 bg-transparent p-0"
        />
        {showAdvanced ? (
          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger asChild>
              <button type="button" className="mp-quiet-action">
                {t('auto.components.settings.TerminalPane.5e5f06c82c', 'Advanced')}
                <ChevronDown className={cn('transition-transform', advancedOpen && 'rotate-180')} />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mp-pairing-advanced">
                <MachineNameField id="mobile-hero-machine-name" />
                {hasLocalNetwork && usingRelay ? (
                  <div className="flex flex-col gap-3">
                    <MobilePairingLocalPathSwitch />
                    {advertisesLocalPath && !networkInSight ? (
                      <>
                        <p className="mp-disclosure-hint">
                          {t(
                            'auto.components.mobile.MobileHero.directAddressHint',
                            'Choose a faster nearby connection over Wi-Fi or Tailscale. Relay still works when you’re away.'
                          )}
                        </p>
                        {networkRow}
                      </>
                    ) : null}
                  </div>
                ) : null}
                {showRelayCell ? <RelayCellLine cell={relayCell} /> : null}
              </div>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </div>
    </div>
  )
}
