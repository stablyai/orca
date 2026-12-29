import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '../../../store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  getPairedMobileDevicesSnapshot,
  usePairedMobileDevices
} from '../../mobile/paired-mobile-devices'
import { useMobilePairingDevicePolling } from '../../mobile/pairing/mobile-pairing-device-polling'
import { useUsedPairingCodeReplacement } from '../../mobile/pairing/use-used-pairing-code-replacement'
import { useMobilePairedDeviceRevocation } from './pairing/use-mobile-paired-device-revocation'
import type { PairingNetworkInterface } from '../../../../../shared/remote-runtime/pairing/pairing-address-auto-selection'
import { MachineNameField } from '../../machine-identity/MachineNameField'
import { MobilePairingQrSection } from './pairing/MobilePairingQrSection'
import { MobilePairedDevicesSection } from './pairing/MobilePairedDevicesSection'
import { MobileAutoRestoreFitSection } from './MobileAutoRestoreFitSection'
import { MobilePairingConnectionOptions } from '../../mobile/pairing/MobilePairingConnectionOptions'
import { MobilePairingSetupSection } from './pairing/MobilePairingSetupSection'
import { MobileRelayMintFailureNotice } from '../../mobile/mobile-relay-mint-failure-notice'
import { WindowsFirewallNotice } from '../../mobile/WindowsFirewallNotice'
import { WslHostsSignedOutMobileNotice } from '../../mobile/WslHostsSignedOutMobileNotice'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  canMintMobilePairingOffer,
  type MobilePairingConnectionMode
} from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '../../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import { useMobilePairingConnectionMode } from '../../mobile/use-mobile-pairing-connection-mode'
import { useMobilePairingAddressPreference } from '../../mobile/use-mobile-pairing-address-preference'
import { usePairingOfferExpiry } from '../../mobile/use-pairing-offer-expiry'
import { useMobileRelayMintRecovery } from '../../mobile/use-mobile-relay-status'
import { useMobilePairingRelayLocalPath } from '../../mobile/use-mobile-pairing-relay-local-path'
import { MOBILE_SETTING_ANCHORS, shouldOpenMobilePairingAddress } from './mobile-pane-search'
import { copyMobileRelayDiagnostics } from './mobile-relay-diagnostics'
import { useAutoGenerateMobileQr } from './pairing/mobile-qr-auto-generate'
import { appStoreActions } from '@/store/actions'
import { useMobilePairingPolicySync } from './use-mobile-pairing-policy-sync'

export function MobilePane(): React.JSX.Element {
  const t = useTranslate()
  const autoRestoreFitMs = useAppStoreKey(
    'settings',
    (settings) => settings?.mobileAutoRestoreFitMs ?? null
  )
  const updateSettings = appStoreActions.updateSettings
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null)
  const [qrSize, setQrSize] = useState<number | null>(null)
  const [pairingUrl, setPairingUrl] = useState<string | null>(null)
  const [qrExpiresAt, setQrExpiresAt] = useState<number | null>(null)
  const [qrError, setQrError] = useState(false)
  const [relayMintFailure, setRelayMintFailure] = useState<MobileRelayMintFailure | null>(null)
  const [endpoint, setEndpoint] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [qrEnlarged, setQrEnlarged] = useState(false)
  const [networkInterfaces, setNetworkInterfaces] = useState<PairingNetworkInterface[]>([])
  const [refreshingNetworkInterfaces, setRefreshingNetworkInterfaces] = useState(false)
  const [codeCopied, setCodeCopied] = useState(false)
  const [deviceCountAtQr, setDeviceCountAtQr] = useState<number | null>(null)
  const signedIn = useAppStoreFields(
    ['orcaProfileAuthStatus'],
    (state) => state.orcaProfileAuthStatus?.state === 'connected'
  )
  const settingsSearchQuery = useAppStoreKey('settingsSearchQuery')
  const [connectionMode, setConnectionMode] = useMobilePairingConnectionMode()
  const relayLocalPath = useMobilePairingRelayLocalPath()
  const [rotateNextQr, setRotateNextQr] = useState(false)
  const codeCopiedResetTimerRef = useRef<number | null>(null)
  // Invalidate late pairing responses after sign-out, mode or address changes.
  const pairingRequestIdRef = useRef(0)
  // Keep invalidatePairing stable so QR/loading changes cannot refetch network interfaces.
  const qrDisplayedRef = useRef(false)
  const loadingRef = useRef(false)
  const mountedRef = useMountedRef()
  const {
    devices,
    loaded: devicesLoaded,
    refresh: refreshDevices
  } = usePairedMobileDevices({ refreshOnMount: false })
  const revokeDevice = useMobilePairedDeviceRevocation(refreshDevices)

  useEffect(() => {
    qrDisplayedRef.current = qrDataUrl != null
    loadingRef.current = loading
  }, [qrDataUrl, loading])

  const clearQrOffer = useCallback((): void => {
    setQrDataUrl(null)
    setQrSize(null)
    setPairingUrl(null)
    setQrExpiresAt(null)
    setQrError(false)
    setEndpoint(null)
  }, [])

  // Policy/endpoint changes invalidate displayed and pending offers; rotate the next credential instead of reusing the discarded one.
  const invalidatePairing = useCallback(
    (opts: { armRotate?: boolean } = {}): void => {
      pairingRequestIdRef.current += 1
      const hadPending = qrDisplayedRef.current || loadingRef.current
      clearQrOffer()
      setRelayMintFailure(null)
      // Superseded finally handlers skip loading cleanup; release the spinner here so Generate cannot remain disabled.
      loadingRef.current = false
      setLoading(false)
      // Main rotates on mode mismatch; extra renderer rotation would race other windows off the fresh token.
      if (hadPending && opts.armRotate !== false) {
        setRotateNextQr(true)
      }
    },
    [clearQrOffer]
  )
  const invalidatePairingAddress = useCallback(() => invalidatePairing(), [invalidatePairing])
  const {
    selectedAddress,
    selectedAddressIsCustom,
    customAddresses,
    selectAddress: handleSelectedAddressChange,
    selectCustomAddress: handleCustomAddressSelect,
    removeCustomAddress: handleCustomAddressRemove,
    selectAddressAfterRefresh
  } = useMobilePairingAddressPreference({
    networkInterfaces,
    onSelectionInvalidated: invalidatePairingAddress
  })

  const clearCodeCopiedResetTimer = useCallback((): void => {
    if (codeCopiedResetTimerRef.current !== null) {
      window.clearTimeout(codeCopiedResetTimerRef.current)
      codeCopiedResetTimerRef.current = null
    }
  }, [])

  const loadDevices = useCallback(async () => {
    try {
      await refreshDevices()
    } catch {
      // Device-list failure must not block pairing.
    }
  }, [refreshDevices])

  const loadNetworkInterfaces = useCallback(
    async (opts: { notifyOnError?: boolean } = {}) => {
      setRefreshingNetworkInterfaces(true)
      try {
        const result = await window.api.mobile.listNetworkInterfaces()
        if (mountedRef.current) {
          setNetworkInterfaces(result.interfaces)
          selectAddressAfterRefresh(result.interfaces)
        }
      } catch {
        if (opts.notifyOnError && mountedRef.current) {
          toast.error(
            translate(
              'auto.components.settings.MobilePane.d714614dbf',
              'Failed to refresh network interfaces'
            )
          )
        }
      } finally {
        if (mountedRef.current) {
          setRefreshingNetworkInterfaces(false)
        }
      }
    },
    [mountedRef, selectAddressAfterRefresh]
  )

  const generateQR = useCallback(
    async (
      opts: { rotate?: boolean; connectionModeOverride?: MobilePairingConnectionMode } = {}
    ) => {
      const preferredMode = opts.connectionModeOverride ?? connectionMode
      if (
        !canMintMobilePairingOffer({
          connectionMode: preferredMode,
          signedIn: useAppStore.getState().orcaProfileAuthStatus?.state === 'connected'
        })
      ) {
        return
      }
      const requestId = ++pairingRequestIdRef.current
      setLoading(true)
      setQrError(false)
      try {
        const result = await window.api.mobile.getPairingQR({
          ...(selectedAddress ? { address: selectedAddress } : {}),
          connectionMode: preferredMode,
          ...(relayLocalPath ? {} : { localPath: false }),
          ...(opts.rotate || rotateNextQr ? { rotate: true } : {})
        })
        // Ignore superseded responses whose policy/address selection is no longer current.
        if (requestId !== pairingRequestIdRef.current) {
          return
        }
        if (result.available) {
          useAppStore.getState().recordFeatureInteraction('mobile-pairing')
          if (mountedRef.current) {
            setQrDataUrl(result.qrDataUrl)
            setQrSize(result.qrSize)
            setPairingUrl(result.pairingUrl)
            setQrExpiresAt(result.expiresAt ?? null)
            setQrError(result.qrDataUrl === null)
            setRelayMintFailure(null)
            setEndpoint(result.endpoint)
            setDeviceCountAtQr(getPairedMobileDevicesSnapshot().length)
            clearCodeCopiedResetTimer()
            setCodeCopied(false)
            setRotateNextQr(false)
            void loadDevices()
          }
        } else if (mountedRef.current) {
          clearQrOffer()
          if (result.reason === 'relay_mint_failed' && result.relayFailure) {
            setRelayMintFailure(result.relayFailure)
            // Reread likely revoked auth so guidance can offer sign-in rather than futile retries.
            void useAppStore.getState().fetchOrcaProfileAuthStatus()
          } else {
            setRelayMintFailure(null)
            toast.error(
              result.guidance ??
                translate(
                  'auto.components.settings.MobilePane.e3c427e020',
                  'Failed to generate QR code'
                )
            )
          }
        }
      } catch {
        if (mountedRef.current && requestId === pairingRequestIdRef.current) {
          // Clear any expired offer so a failed refresh never leaves a dead QR displayed as ready.
          clearQrOffer()
          setRelayMintFailure(null)
          toast.error(
            translate(
              'auto.components.settings.MobilePane.e3c427e020',
              'Failed to generate QR code'
            )
          )
        }
      } finally {
        if (mountedRef.current && requestId === pairingRequestIdRef.current) {
          setLoading(false)
        }
      }
    },
    [
      clearCodeCopiedResetTimer,
      clearQrOffer,
      connectionMode,
      loadDevices,
      mountedRef,
      relayLocalPath,
      rotateNextQr,
      selectedAddress
    ]
  )

  const handledModeRef = useMobilePairingPolicySync({
    connectionMode,
    relayLocalPath,
    signedIn,
    setRelayMintFailure,
    qrDisplayedRef,
    loadingRef,
    invalidatePairing,
    generateQR
  })

  const changeConnectionMode = useCallback(
    (nextMode: MobilePairingConnectionMode) => {
      if (nextMode === connectionMode) {
        return
      }
      handledModeRef.current = nextMode
      setConnectionMode(nextMode)
      void updateSettings({ mobilePairingConnectionMode: nextMode })
      // Recover Relay failures through immediate LAN minting; main can choose the default address.
      const shouldRecoverWithLan = relayMintFailure != null && nextMode === 'local-only'
      // Main rotates old-policy codes on mode mismatch; avoid arming a duplicate rotate.
      invalidatePairing({ armRotate: false })
      if (
        shouldRecoverWithLan &&
        canMintMobilePairingOffer({ connectionMode: nextMode, signedIn })
      ) {
        void generateQR({ rotate: false, connectionModeOverride: 'local-only' })
      }
    },
    [
      connectionMode,
      generateQR,
      handledModeRef,
      invalidatePairing,
      relayMintFailure,
      signedIn,
      updateSettings,
      setConnectionMode
    ]
  )

  const copyRelayDiagnostics = useCallback(async (): Promise<boolean> => {
    if (relayMintFailure == null) {
      return false
    }
    return copyMobileRelayDiagnostics({
      connectionMode,
      failure: relayMintFailure,
      selectedAddress,
      isMounted: () => mountedRef.current
    })
  }, [connectionMode, mountedRef, relayMintFailure, selectedAddress])

  useEffect(() => {
    void loadNetworkInterfaces()
  }, [loadNetworkInterfaces])
  useEffect(() => {
    if (!devicesLoaded) {
      void loadDevices()
    }
  }, [devicesLoaded, loadDevices])

  useMobileRelayMintRecovery({
    failure: connectionMode === 'automatic' ? relayMintFailure : null,
    busy: loading,
    onRecover: () => void generateQR({ rotate: true })
  })

  // Refresh ahead of expiry; the old code stays valid for a phone mid-scan.
  usePairingOfferExpiry(pairingUrl != null ? qrExpiresAt : null, () => void generateQR())

  useMobilePairingDevicePolling({
    deviceCountAtQr,
    currentDeviceCount: devices.length,
    loadDevices
  })
  useUsedPairingCodeReplacement(
    pairingUrl,
    devicesLoaded ? devices.length : null,
    () => void generateQR()
  )

  const canGenerate = canMintMobilePairingOffer({ connectionMode, signedIn })
  useAutoGenerateMobileQr('local', canGenerate, () => {
    void generateQR()
  })

  return (
    <>
      {/* empty:hidden drops the row (and its rule) when the field renders nothing on web clients. */}
      <div data-settings-row="" className="py-4 empty:hidden">
        <MachineNameField id="mobile-machine-name" />
      </div>

      <div id={MOBILE_SETTING_ANCHORS.pairing} data-settings-row="" className="space-y-6 py-4">
        <MobilePairingSetupSection
          connectionMode={connectionMode}
          canGenerate={canGenerate}
          addressDisclosureForcedOpen={shouldOpenMobilePairingAddress(settingsSearchQuery)}
          connectionPathControl={
            <MobilePairingConnectionOptions
              value={connectionMode}
              onChange={changeConnectionMode}
              relayMintFailed={relayMintFailure != null && connectionMode === 'automatic'}
              relayMintRetrying={
                relayMintFailure != null && connectionMode === 'automatic' && loading
              }
            />
          }
          networkInterfaces={networkInterfaces}
          customAddresses={customAddresses}
          selectedAddress={selectedAddress}
          selectedAddressIsCustom={selectedAddressIsCustom}
          onSelectedAddressChange={handleSelectedAddressChange}
          onCustomAddressSelect={handleCustomAddressSelect}
          onCustomAddressRemove={handleCustomAddressRemove}
          refreshingNetworkInterfaces={refreshingNetworkInterfaces}
          onRefreshNetworkInterfaces={() => void loadNetworkInterfaces({ notifyOnError: true })}
          loading={loading}
          hasQrCode={qrDataUrl != null}
          showGenerateAction={relayMintFailure == null && canGenerate}
          onGenerateQr={() => void generateQR({ rotate: qrDataUrl != null })}
        />

        {relayMintFailure != null && connectionMode === 'automatic' ? (
          <MobileRelayMintFailureNotice
            failure={relayMintFailure}
            onUseLan={() => changeConnectionMode('local-only')}
            onRetry={() => void generateQR({ rotate: true })}
            onCopyDiagnostics={copyRelayDiagnostics}
            busy={loading}
          />
        ) : null}

        <span className="sr-only" role="status" aria-live="polite">
          {pairingUrl != null && !loading
            ? t('auto.components.settings.MobilePane.pairingCodeReady', 'Pairing code ready')
            : ''}
        </span>

        <MobilePairingQrSection
          qrDataUrl={qrDataUrl}
          qrSize={qrSize}
          qrError={qrError}
          pairingUrl={pairingUrl}
          endpoint={endpoint}
          refreshesAutomatically={qrExpiresAt != null}
          qrEnlarged={qrEnlarged}
          codeCopied={codeCopied}
          onQrEnlargedChange={setQrEnlarged}
          onCodeCopiedChange={setCodeCopied}
          onClearCodeCopiedTimer={clearCodeCopiedResetTimer}
        />

        <WindowsFirewallNotice
          pairingReady={pairingUrl != null && endpoint != null}
          address={selectedAddress}
          usingRelay={connectionMode === 'automatic'}
        />

        <WslHostsSignedOutMobileNotice visible={signedIn && connectionMode === 'automatic'} />
      </div>

      <div id={MOBILE_SETTING_ANCHORS.devices} data-settings-row="" className="py-4">
        <MobilePairedDevicesSection
          devices={devices}
          hasQrCode={qrDataUrl != null}
          onRevokeDevice={(deviceId) => void revokeDevice(deviceId)}
        />
      </div>

      <div data-settings-row="" className="py-4">
        <MobileAutoRestoreFitSection
          autoRestoreFitMs={autoRestoreFitMs}
          onAutoRestoreFitChange={(ms) => void updateSettings({ mobileAutoRestoreFitMs: ms })}
        />
      </div>
    </>
  )
}
