import type { MobilePairingConnectionMode } from '#shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '../../lib/class-names'

type MissingQrContext = {
  relayMintFailure: MobileRelayMintFailure | null
  canGeneratePairing: boolean
  connectionMode: MobilePairingConnectionMode
  pairingQrError: boolean
  pairingUrl: string | null
}

function missingQrMessage(
  {
    relayMintFailure,
    canGeneratePairing,
    connectionMode,
    pairingQrError,
    pairingUrl
  }: MissingQrContext,
  t: Translate
): string {
  if (relayMintFailure != null) {
    return t('auto.components.mobile.MobileHero.noRelayCode', 'No pairing code available')
  }
  if (!canGeneratePairing && connectionMode === 'automatic') {
    return t(
      'auto.components.mobile.MobileHero.qrSignInRequired',
      'Sign in to create a Relay pairing code'
    )
  }
  if (pairingQrError && pairingUrl != null) {
    return t(
      'auto.components.mobile.MobileHero.qrRenderFailed',
      'QR couldn’t be rendered. Copy the pairing code instead.'
    )
  }
  if (!canGeneratePairing) {
    return t('auto.components.mobile.MobileHero.noPairingCode', 'No pairing code available')
  }
  return t(
    'auto.components.mobile.MobileHero.qrGeneratePrompt',
    'Generate a pairing code to continue'
  )
}

export function MobilePairingQr({
  dataUrl,
  loading,
  ...missingQrContext
}: MissingQrContext & { dataUrl: string | null; loading: boolean }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mp-pairing-qr">
      <div className="mp-qr mp-qr-large" aria-busy={loading}>
        {dataUrl ? (
          <img
            src={dataUrl}
            alt={t('auto.components.mobile.MobileHero.27735e5f4e', 'Pairing QR')}
            className={cn(loading && 'mp-qr-refreshing')}
          />
        ) : null}
        {loading ? (
          <span className="mp-qr-loading">
            {t('auto.components.mobile.MobileHero.65b3f2e8bc', 'Generating…')}
          </span>
        ) : null}
        {!loading && dataUrl == null ? (
          <span className="mp-qr-empty text-center text-xs text-muted-foreground px-3">
            {missingQrMessage(missingQrContext, t)}
          </span>
        ) : null}
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {dataUrl != null && !loading
          ? t('auto.components.mobile.MobileHero.pairingCodeReady', 'Pairing code ready')
          : ''}
      </span>
    </div>
  )
}
