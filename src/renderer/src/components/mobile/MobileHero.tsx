import { toast } from 'sonner'
import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, Copy } from 'lucide-react'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { cn } from '../../lib/class-names'
import type { PairingNetworkInterface } from '../../../../shared/remote-runtime/pairing/pairing-address-auto-selection'
import { AndroidLogo, IosBrandIcon } from './MobileBrandIcons'
import type { InstallCopy } from './mobile-platform-copy'
import type { MobilePairingConnectionMode } from '../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import { MobileHeroPairingStep } from './MobileHeroPairingStep'
import { MobileAndroidInstallHelp } from './MobileAndroidInstallHelp'
import { useTranslate } from '@/i18n/use-translate'

export type Platform = 'ios' | 'android'
export type StepIndex = 0 | 1

type HeroFlowProps = {
  stepIdx: StepIndex
  platform: Platform
  onPlatformChange: (next: Platform) => void
  installQrUrl: string | null
  installCopy: InstallCopy
  onOpenAndroidInstallGuide: () => void
  onOpenInstallUrl: () => void
  pairQrDataUrl: string | null
  pairQrSize?: number | null
  pairingUrl: string | null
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
  onBack: () => void
  onContinue: () => void
  onDone?: () => void
}

export function HeroFlow({
  stepIdx,
  platform,
  onPlatformChange,
  installQrUrl,
  installCopy,
  onOpenAndroidInstallGuide,
  onOpenInstallUrl,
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
  refreshingNetworkInterfaces,
  onBack,
  onContinue,
  onDone
}: HeroFlowProps): React.JSX.Element {
  const t = useTranslate()
  const { copyText, status: copyStatus } = useClipboardTextCopyFeedback(installCopy.url, {
    onCopyError: (error) => {
      console.error('writeClipboardText failed', error)
      toast.error(t('auto.components.mobile.MobilePage.baea63c445', 'Failed to copy link'))
    }
  })
  const CopyIcon = copyStatus === 'copied' ? Check : Copy

  const isLast = stepIdx === 1
  const screenRefs = useRef<(HTMLDivElement | null)[]>([])
  const [viewportHeight, setViewportHeight] = useState<number>()

  useLayoutEffect(() => {
    const activeScreen = screenRefs.current[stepIdx]
    if (!activeScreen) {
      return
    }

    const measure = (): void => setViewportHeight(activeScreen.scrollHeight)
    measure()

    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(activeScreen)
    return () => observer.disconnect()
  }, [stepIdx])

  return (
    <div className="mp-flow-card">
      <div
        className="mp-flow-viewport"
        style={viewportHeight === undefined ? undefined : { height: viewportHeight }}
      >
        <div
          ref={(element) => {
            screenRefs.current[0] = element
          }}
          className={cn('mp-flow-screen', stepIdx === 0 ? 'is-active' : 'is-past')}
          aria-hidden={stepIdx !== 0}
          inert={stepIdx !== 0}
        >
          <div className="mp-step2-layout">
            <div className="mp-step2-copy">
              <div className="mp-eyebrow-row">
                <div className="mp-step-num">{stepIdx + 1}</div>
                <span className="mp-eyebrow">
                  {t('auto.components.mobile.MobileHero.92ddfdfa1f', 'Step 1 of 2')}
                </span>
              </div>
              <h2 className="mp-h2">
                {t('auto.components.mobile.MobileHero.0d9b33299e', 'Download the app.')}
              </h2>
              <p className="mp-lead-sm">
                {t(
                  'auto.components.mobile.MobileHero.e75647ace0',
                  "Scan this download QR with your phone's camera. Already have Quibo Mobile? Continue to step 2 for the pairing QR."
                )}
              </p>
              <div className="mp-tab-toggle">
                <button
                  type="button"
                  className={cn(platform === 'ios' && 'is-active')}
                  aria-pressed={platform === 'ios'}
                  onClick={() => onPlatformChange('ios')}
                >
                  <IosBrandIcon />
                  {t('auto.components.mobile.MobileHero.711e6f4b47', 'iOS')}
                </button>
                <button
                  type="button"
                  className={cn(platform === 'android' && 'is-active')}
                  aria-pressed={platform === 'android'}
                  onClick={() => onPlatformChange('android')}
                >
                  <AndroidLogo />
                  {t('auto.components.mobile.MobileHero.ac1eb64952', 'Android')}
                </button>
              </div>
              <div className="mp-inline-actions">
                <button type="button" className="mp-ghost-action" onClick={onOpenInstallUrl}>
                  {installCopy.ctaLabel}
                </button>
                <button type="button" className="mp-text-link" onClick={() => void copyText()}>
                  <CopyIcon className="size-3.5" />
                  {t('auto.components.mobile.MobileHero.aa97420ba4', 'Copy install link')}
                </button>
                <span role="status" className="sr-only">
                  {copyStatus === 'copied' &&
                    t('auto.components.mobile.MobilePage.fad833de8d', 'Install link copied')}
                </span>
              </div>
              {platform === 'android' ? (
                <MobileAndroidInstallHelp onOpenGuide={onOpenAndroidInstallGuide} />
              ) : null}
            </div>
            <div className="mp-qr mp-qr-large">
              {installQrUrl ? (
                <img
                  src={installQrUrl}
                  alt={t('auto.components.mobile.MobileHero.3241f3c26a', 'Install QR')}
                />
              ) : null}
            </div>
          </div>
        </div>

        <div
          ref={(element) => {
            screenRefs.current[1] = element
          }}
          className={cn('mp-flow-screen', stepIdx === 1 && 'is-active')}
          aria-hidden={stepIdx !== 1}
          inert={stepIdx !== 1}
        >
          <MobileHeroPairingStep
            pairQrDataUrl={pairQrDataUrl}
            pairQrSize={pairQrSize}
            pairingUrl={pairingUrl}
            pairingEndpoint={pairingEndpoint}
            pairingQrError={pairingQrError}
            relayMintFailure={relayMintFailure}
            onUseLan={onUseLan}
            onRetryRelay={onRetryRelay}
            onCopyRelayDiagnostics={onCopyRelayDiagnostics}
            pairLoading={pairLoading}
            connectionMode={connectionMode}
            onConnectionModeChange={onConnectionModeChange}
            onRegeneratePairing={onRegeneratePairing}
            canGeneratePairing={canGeneratePairing}
            networkInterfaces={networkInterfaces}
            customAddresses={customAddresses}
            selectedAddress={selectedAddress}
            selectedAddressIsCustom={selectedAddressIsCustom}
            onSelectedAddressChange={onSelectedAddressChange}
            onCustomAddressSelect={onCustomAddressSelect}
            onCustomAddressRemove={onCustomAddressRemove}
            beforeCustomAddressChange={beforeCustomAddressChange}
            onRefreshNetworkInterfaces={onRefreshNetworkInterfaces}
            refreshingNetworkInterfaces={refreshingNetworkInterfaces}
          />
        </div>
      </div>

      <div className="mp-flow-actions">
        <button type="button" className="mp-flow-back" onClick={onBack}>
          <ArrowLeft className="size-3" />
          {t('auto.components.mobile.MobileHero.b622eba64d', 'Back')}
        </button>
        {isLast ? (
          onDone ? (
            <button
              type="button"
              className="mp-primary-action mp-flow-primary-action"
              onClick={onDone}
            >
              {t('auto.components.mobile.MobileHero.3f90dbd274', 'Done')}
              <ArrowRight className="size-3.5" />
            </button>
          ) : (
            <span />
          )
        ) : (
          <button
            type="button"
            className="mp-flow-continue mp-flow-primary-action"
            onClick={onContinue}
          >
            {t('auto.components.mobile.MobileHero.a8fb43cf1c', 'Continue')}
            <ArrowRight className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  )
}
