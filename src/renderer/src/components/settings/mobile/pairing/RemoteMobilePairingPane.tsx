import { useCallback, useRef, useState } from 'react'
import { CircleAlert, Loader2, QrCode, RefreshCw } from 'lucide-react'
import { Button } from '../../../ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useBotHostHas, useBotHostVerified } from '@/lib/bot-host-status'
import {
  cancelBotHostSignIn,
  startBotHostSignIn,
  useBotHostSignIn
} from '@/lib/bot-host-orca-account'
import {
  BotHostSignInBlocked,
  useBotHostSignInFromHere
} from '../../../bots/bot-host-sign-in-from-here'
import { MobilePairingPathOption } from '../../../mobile/pairing/MobilePairingPathOption'
import { MobilePairingQrSection } from './MobilePairingQrSection'
import { MobilePairedDevicesSection } from './MobilePairedDevicesSection'
import { useAutoGenerateMobileQr } from './mobile-qr-auto-generate'
import { useRemoteMobilePairing } from './use-remote-mobile-pairing'
import { MOBILE_SETTING_ANCHORS } from '../mobile-pane-search'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isConnectedRuntimeHostState } from '../../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import type { MobilePairingConnectionMode } from '../../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'

const TERMINAL_FALLBACK_COMMAND = 'orca pair --mobile --relay'

export function RemoteMobilePairingPane({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element {
  const t = useTranslate()
  const hostId = toRuntimeExecutionHostId(environmentId)
  const hostName = useAppStoreKey(
    'runtimeEnvironments',
    (runtimeEnvironments) =>
      runtimeEnvironments.find((e) => e.id === environmentId)?.name ?? environmentId
  )
  const connected = useRuntimeHostStatusSelector(environmentId, (e) =>
    isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(e))
  )
  const verified = useBotHostVerified(hostId)
  const capable = useBotHostHas(hostId, PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY)
  const signInFromHere = useBotHostSignInFromHere(hostId)
  const signInView = useBotHostSignIn(hostId)
  const [qrEnlarged, setQrEnlarged] = useState(false)
  const [codeCopied, setCodeCopied] = useState(false)
  const clearCodeCopiedTimer = useCallback(() => {}, [])
  const optionRefs = useRef<Record<MobilePairingConnectionMode, HTMLDivElement | null>>({
    automatic: null,
    'local-only': null
  })
  const remote = useRemoteMobilePairing({ environmentId, capable, connected })
  const ready = connected && capable
  const { connectionMode, qrDataUrl, pairingUrl, qrExpiresAt, direct, unavailable, loading } =
    remote
  const generateOffer = remote.generateOffer
  useAutoGenerateMobileQr(environmentId, ready && verified, () => void generateOffer())

  const handleArrowKeys = (event: React.KeyboardEvent): void => {
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      return
    }
    const target = event.target
    if (!(target instanceof HTMLElement) || target.getAttribute('role') !== 'radio') {
      return
    }
    event.preventDefault()
    const next: MobilePairingConnectionMode =
      connectionMode === 'automatic' ? 'local-only' : 'automatic'
    remote.changeConnectionMode(next)
    optionRefs.current[next]?.focus()
  }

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
                  'Update Quibo on {{host}} to pair a phone from here.',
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
              <div className="space-y-2">
                <p className="text-xs font-medium text-foreground">
                  {t('auto.components.settings.MobilePairingSetupSection.step1Title', 'Connection')}
                </p>
                <div
                  role="radiogroup"
                  aria-label={t(
                    'components.settings.mobile.remote.pathGroup',
                    'How the phone reaches {{host}}',
                    h
                  )}
                  onKeyDown={handleArrowKeys}
                  className="overflow-hidden rounded-md border border-border"
                >
                  <MobilePairingPathOption
                    optionRef={(el) => {
                      optionRefs.current.automatic = el
                    }}
                    selected={connectionMode === 'automatic'}
                    tabIndex={connectionMode === 'automatic' ? 0 : -1}
                    positionInSet={1}
                    setSize={2}
                    onSelect={() => remote.changeConnectionMode('automatic')}
                    title={t(
                      'auto.components.settings.MobilePairingConnectionOptions.anywhereTitle',
                      'Quibo Relay'
                    )}
                    description={t(
                      'components.settings.mobile.remote.relayDescription',
                      'Phone can be on cellular or any Wi‑Fi. Uses {{host}}’s Quibo account.',
                      h
                    )}
                  />
                  <div className="border-t border-border" />
                  <MobilePairingPathOption
                    optionRef={(el) => {
                      optionRefs.current['local-only'] = el
                    }}
                    selected={connectionMode === 'local-only'}
                    tabIndex={connectionMode === 'local-only' ? 0 : -1}
                    positionInSet={2}
                    setSize={2}
                    onSelect={() => remote.changeConnectionMode('local-only')}
                    title={t(
                      'auto.components.settings.MobilePairingConnectionOptions.localTitle',
                      'LAN'
                    )}
                    description={t(
                      'components.settings.mobile.remote.localDescription',
                      'Phone must be on the same network or Tailscale as {{host}}.',
                      h
                    )}
                  />
                </div>
              </div>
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
                      '{{host}} needs to sign in to Quibo for Relay.',
                      h
                    )}
                  </p>
                  {signInFromHere === 'start' ? (
                    <div className="space-y-2">
                      {signInView.phase === 'waiting' ? (
                        <div className="space-y-1.5 text-foreground">
                          <p>
                            {t(
                              'components.settings.mobile.remote.signInWaiting',
                              'Approve the sign-in in your browser. Confirmation code: {{code}}',
                              { code: signInView.prompt.userCode }
                            )}
                          </p>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => cancelBotHostSignIn(hostId)}
                          >
                            {t('common.cancel', 'Cancel')}
                          </Button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          disabled={signInView.phase === 'starting'}
                          onClick={() => void startBotHostSignIn(hostId)}
                        >
                          {signInView.phase === 'starting' ? (
                            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                          ) : null}
                          {t(
                            'components.settings.mobile.remote.signInHost',
                            'Sign {{host}} in to Quibo',
                            h
                          )}
                        </Button>
                      )}
                      {signInView.phase === 'failed' && signInView.error ? (
                        <p>{signInView.error}</p>
                      ) : null}
                    </div>
                  ) : signInFromHere !== null ? (
                    <div className="space-y-1 text-foreground">
                      <BotHostSignInBlocked hostId={hostId} host={hostName} why={signInFromHere} />
                    </div>
                  ) : null}
                </>
              ) : relayNotEntitled ? (
                <p>
                  {t(
                    'components.settings.mobile.remote.relayNotEntitled',
                    'Quibo Relay isn’t included with the Quibo account {{host}} is signed in to.',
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
              'Relay only: {{host}} only listens on itself, so your phone connects through Quibo Relay.',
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
