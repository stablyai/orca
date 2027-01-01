import { useCallback, useState } from 'react'
import { CircleAlert, Loader2, QrCode, RefreshCw } from 'lucide-react'
import { Button } from '../../../ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useSavedHostName } from '@/runtime/hosts/display/saved-host-name'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useBotHostHas, useBotHostVerified } from '@/lib/bot-host-status'
import { useBotHostSignInFromHere } from '@/components/bots/hosts/bot-host-sign-in-from-here'
import { MobilePairingQrSection } from './MobilePairingQrSection'
import { PairingConnectionChoice } from './PairingConnectionChoice'
import { RelayHostSignIn } from './RelayHostSignIn'
import { MobilePairedDevicesSection } from './MobilePairedDevicesSection'
import { useAutoGenerateMobileQr } from './mobile-qr-auto-generate'
import { useRemoteMobilePairing } from './use-remote-mobile-pairing'
import { MOBILE_SETTING_ANCHORS } from '../mobile-pane-search'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isConnectedRuntimeHostState } from '../../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'

const TERMINAL_FALLBACK_COMMAND = 'orca pair --mobile --relay'

export function RemoteMobilePairingPane({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element {
  const t = useTranslate()
  const hostId = toRuntimeExecutionHostId(environmentId)
  const hostName = useSavedHostName(environmentId) ?? environmentId
  const connected = useRuntimeHostStatusSelector(environmentId, (e) =>
    isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(e))
  )
  const verified = useBotHostVerified(hostId)
  const capable = useBotHostHas(hostId, PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY)
  // Read here, not in the notice, so the host's account is known before the notice needs it.
  const signInFromHere = useBotHostSignInFromHere(hostId)
  const [qrEnlarged, setQrEnlarged] = useState(false)
  const [codeCopied, setCodeCopied] = useState(false)
  const clearCodeCopiedTimer = useCallback(() => {}, [])
  const remote = useRemoteMobilePairing({ environmentId, capable, connected })
  const ready = connected && capable
  const { connectionMode, qrDataUrl, pairingUrl, qrExpiresAt, direct, unavailable, loading } =
    remote
  const generateOffer = remote.generateOffer
  useAutoGenerateMobileQr(environmentId, ready && verified, () => void generateOffer())

  const relaySignedOut = unavailable?.relayFailure?.code === 'relay_signed_out'
  const relayNotEntitled = unavailable?.relayFailure?.code === 'relay_not_entitled'
  const noLanRoute = unavailable?.reason === 'no_route' && connectionMode === 'local-only'
  const h = { host: hostName }

  return (
    <>
      <div id={MOBILE_SETTING_ANCHORS.pairing} data-settings-row="" className="space-y-6 py-4">
        <section className="space-y-5">
          <div className="space-y-1">
            <h3 className="text-sm font-medium">
              {t('components.settings.mobile.remote.title', 'Pair a phone to {{host}}', h)}
            </h3>
            <p className="text-xs text-muted-foreground">
              {t(
                'components.settings.mobile.remote.overview',
                'Your phone connects directly to {{host}}.',
                h
              )}
            </p>
          </div>
          {!connected ? (
            <div
              className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/30 p-3 text-xs text-muted-foreground"
              data-testid="remote-mobile-offline-notice"
            >
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <p>
                {t(
                  'components.settings.mobile.remote.offline',
                  '{{host}} is offline. Reconnect to {{host}} to pair a phone.',
                  h
                )}
              </p>
            </div>
          ) : verified && !capable ? (
            <div
              className="space-y-2 rounded-lg border border-border/60 bg-muted/30 p-3 text-xs text-muted-foreground"
              data-testid="remote-mobile-update-notice"
            >
              <p className="font-medium text-foreground">
                {t(
                  'components.settings.mobile.remote.updateRequired',
                  'Update Orca on {{host}} to pair a phone from here.',
                  h
                )}
              </p>
              <p>
                {t(
                  'components.settings.mobile.remote.terminalFallback',
                  'Until then, run this in a terminal on {{host}}:',
                  h
                )}
              </p>
              <code className="block rounded bg-muted px-2.5 py-1.5 font-mono text-[11px] text-foreground">
                {TERMINAL_FALLBACK_COMMAND}
              </code>
            </div>
          ) : (
            <>
              <PairingConnectionChoice
                host={hostName}
                mode={connectionMode}
                onChange={remote.changeConnectionMode}
              />
              <Button
                onClick={() => void generateOffer({ rotate: qrDataUrl != null })}
                disabled={loading || !verified}
                size="sm"
              >
                {loading ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : qrDataUrl != null ? (
                  <RefreshCw className="size-3.5" />
                ) : (
                  <QrCode className="size-3.5" />
                )}
                {qrDataUrl != null
                  ? t(
                      'auto.components.settings.MobilePairingSetupSection.regenerate',
                      'Regenerate QR code'
                    )
                  : t(
                      'auto.components.settings.MobilePairingSetupSection.generate',
                      'Generate QR code'
                    )}
              </Button>
            </>
          )}
        </section>

        {ready && unavailable ? (
          <div
            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            data-testid="remote-mobile-unavailable-notice"
            role="alert"
          >
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1 space-y-2">
              {relaySignedOut ? (
                <>
                  <p className="font-medium">
                    {t(
                      'components.settings.mobile.remote.relaySignedOutTitle',
                      '{{host}} needs to sign in to Orca for Relay.',
                      h
                    )}
                  </p>
                  <RelayHostSignIn hostId={hostId} host={hostName} how={signInFromHere} />
                </>
              ) : relayNotEntitled ? (
                <p>
                  {t(
                    'components.settings.mobile.remote.relayNotEntitled',
                    'Orca Relay isn’t included with the Orca account {{host}} is signed in to.',
                    h
                  )}
                </p>
              ) : noLanRoute ? (
                <>
                  <p>{unavailable.guidance}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      remote.changeConnectionMode('automatic')
                      void generateOffer({ mode: 'automatic' })
                    }}
                  >
                    {t('components.settings.mobile.remote.useRelay', 'Use Relay')}
                  </Button>
                </>
              ) : (
                <>
                  <p>{unavailable.guidance}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void generateOffer({ rotate: true })}
                  >
                    {t('bots.host.signIn.readAgain', 'Try again')}
                  </Button>
                </>
              )}
            </div>
          </div>
        ) : null}

        {ready && pairingUrl != null && !direct ? (
          <p className="text-xs text-muted-foreground" data-testid="remote-mobile-relay-only-note">
            {t(
              'components.settings.mobile.remote.relayOnlyNote',
              'Relay only: {{host}} only listens on itself, so your phone connects through Orca Relay.',
              h
            )}
          </p>
        ) : null}

        {ready ? (
          <MobilePairingQrSection
            qrDataUrl={qrDataUrl}
            qrSize={remote.qrSize}
            qrError={remote.qrError}
            pairingUrl={pairingUrl}
            endpoint={null}
            refreshesAutomatically={qrExpiresAt != null}
            qrEnlarged={qrEnlarged}
            codeCopied={codeCopied}
            onQrEnlargedChange={setQrEnlarged}
            onCodeCopiedChange={setCodeCopied}
            onClearCodeCopiedTimer={clearCodeCopiedTimer}
          />
        ) : null}
      </div>

      {ready ? (
        <div id={MOBILE_SETTING_ANCHORS.devices} data-settings-row="" className="py-4">
          <MobilePairedDevicesSection
            devices={remote.devices}
            hasQrCode={qrDataUrl != null}
            onRevokeDevice={(id) => void remote.revokeDevice(id)}
          />
        </div>
      ) : null}
    </>
  )
}
