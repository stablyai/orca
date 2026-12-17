import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import '@/assets/mobile-page.css'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { canUseMobileRelay } from '../../../../shared/mobile-relay-availability'
import {
  isRailDestinationShown,
  setRailDestinationShown
} from '@/components/app-rail/app-rail-destinations'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Platform, StepIndex } from './MobileHero'
import type { PairingNetworkInterface } from '../../../../shared/remote-runtime/pairing/pairing-address-auto-selection'
import { translate } from '@/i18n/i18n'
import { useMobilePageEscape } from './use-mobile-page-escape'
import { MobilePageContent } from './MobilePageContent'
import { useMobileInstallQr } from './use-mobile-install-qr'
import {
  canMintMobilePairingOffer,
  type MobilePairingConnectionMode
} from '../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import { useMobilePairingConnectionMode } from './use-mobile-pairing-connection-mode'
import { useMobilePairingRelayLocalPath } from './use-mobile-pairing-relay-local-path'
import { useMobilePairingGeneration } from './use-mobile-pairing-generation'
import { useMobilePairingQrInvalidation } from './use-mobile-pairing-qr-invalidation'
import { useMobileInstallActions } from './use-mobile-install-actions'
import { useMobilePagePairedDevices } from './use-mobile-page-paired-devices'
import { usePairingOfferExpiry } from './use-pairing-offer-expiry'
import { useMobileRelayMintRecovery } from './use-mobile-relay-status'
import type { MobileRelayMintFailure } from '../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import {
  type MobilePairingAddressChange,
  useMobilePairingAddressPreference
} from './use-mobile-pairing-address-preference'
import { appStoreActions } from '@/store/actions'

export default function MobilePage(): React.JSX.Element {
  const [stepIdx, setStepIdx] = useState<StepIndex>(0)

  const [platform, setPlatform] = useState<Platform>('ios')

  const [pairQrDataUrl, setPairQrDataUrl] = useState<string | null>(null)
  const [pairQrSize, setPairQrSize] = useState<number | null>(null)
  const [pairingUrl, setPairingUrl] = useState<string | null>(null)
  const [pairExpiresAt, setPairExpiresAt] = useState<number | null>(null)
  const [pairingEndpoint, setPairingEndpoint] = useState<string | null>(null)
  const [pairingQrError, setPairingQrError] = useState(false)
  const [relayMintFailure, setRelayMintFailure] = useState<MobileRelayMintFailure | null>(null)
  const [pairLoading, setPairLoading] = useState(false)
  const signedIn = useAppStoreFields(['topoProfileAuthStatus'], (state) =>
    canUseMobileRelay(state.topoProfileAuthStatus)
  )
  const refreshAuthStatus = appStoreActions.fetchTopoProfileAuthStatus
  const [connectionMode, setConnectionMode] = useMobilePairingConnectionMode()
  const relayLocalPath = useMobilePairingRelayLocalPath()
  const [networkInterfaces, setNetworkInterfaces] = useState<PairingNetworkInterface[]>([])
  const pairingAddressChangeRef = useRef<(change: MobilePairingAddressChange) => void>(() => {})
  const notifyPairingAddressChange = useCallback(
    (change: MobilePairingAddressChange): void => pairingAddressChangeRef.current(change),
    []
  )
  const {
    selectedAddress,
    selectedAddressIsCustom,
    customAddresses,
    selectAddress: handleAddressChange,
    selectCustomAddress: handleCustomAddressSelect,
    removeCustomAddress: handleCustomAddressRemove,
    selectAddressAfterRefresh
  } = useMobilePairingAddressPreference({
    networkInterfaces,
    onSelectionInvalidated: notifyPairingAddressChange
  })
  const [refreshingNetworkInterfaces, setRefreshingNetworkInterfaces] = useState(false)
  const hasGeneratedRef = useRef(false)
  const pairingRequestIdRef = useRef(0)
  // Gate minting on this visit’s settled lookup; a shared busy flag cannot distinguish overlapping requests.
  const [pairingFlowVisit, setPairingFlowVisit] = useState(0)
  const [addressedFlowVisit, setAddressedFlowVisit] = useState<number | null>(null)
  const pairingAddressSettled = addressedFlowVisit === pairingFlowVisit
  const networkInterfacesRequestIdRef = useRef(0)
  const mountedRef = useMountedRef()
  const closeMobilePage = appStoreActions.closeMobilePage
  const showMobileButton = useAppStoreFields(['settings', 'appRailPreview'], (state) =>
    isRailDestinationShown(state, 'mobile')
  )
  const updateSettings = appStoreActions.updateSettings
  const {
    devices,
    enterFlow: showFirstPairingFlow,
    handleBack,
    pairAnotherDevice: showPairAnotherDeviceFlow,
    revokeDevice,
    revokingDeviceIds,
    showPairedDevices,
    stage
  } = useMobilePagePairedDevices({ stepIdx, setStepIdx })
  const installQrUrl = useMobileInstallQr(stage, platform)
  const { copyInstallUrl, openAndroidInstallGuide, openInstallUrl } =
    useMobileInstallActions(platform)

  const { generatePairing } = useMobilePairingGeneration({
    connectionMode,
    localPath: relayLocalPath,
    signedIn,
    selectedAddress,
    mountedRef,
    hasGeneratedRef,
    pairingRequestIdRef,
    setPairQrDataUrl,
    setPairQrSize,
    setPairingUrl,
    setPairExpiresAt,
    setPairingEndpoint,
    setPairingQrError,
    setPairLoading,
    setRelayMintFailure,
    refreshAuthStatus
  })
  useLayoutEffect(() => {
    pairingAddressChangeRef.current = ({ address, source }) => {
      const pairingContext = { connectionMode, signedIn }
      if (source === 'user') {
        if (canMintMobilePairingOffer(pairingContext)) {
          void generatePairing(true, address ?? '')
        }
        return
      }
      if (source === 'refresh') {
        if (hasGeneratedRef.current && canMintMobilePairingOffer(pairingContext)) {
          void generatePairing(true, address)
        }
        return
      }
      const shouldRegenerate = hasGeneratedRef.current || pairLoading
      pairingRequestIdRef.current += 1
      hasGeneratedRef.current = false
      setPairQrDataUrl(null)
      setPairQrSize(null)
      setPairingUrl(null)
      setPairingQrError(false)
      setRelayMintFailure(null)
      setPairLoading(false)
      if (shouldRegenerate && canMintMobilePairingOffer(pairingContext)) {
        void generatePairing(true, address ?? '')
      }
    }
  }, [connectionMode, generatePairing, pairLoading, signedIn])

  const handleConnectionModeChange = useCallback(
    (nextMode: MobilePairingConnectionMode): void => {
      if (nextMode === connectionMode) {
        return
      }
      // Central invalidation handles QR replacement for both this pick and cross-window preference changes.
      setRelayMintFailure(null)
      setConnectionMode(nextMode)
      void updateSettings({ mobilePairingConnectionMode: nextMode })
    },
    [connectionMode, updateSettings, setConnectionMode]
  )

  const copyRelayDiagnostics = useCallback(async (): Promise<void> => {
    if (relayMintFailure == null) {
      return
    }
    // Why: users share this payload — the selected address would leak a LAN/Tailscale IP or hostname.
    const payload = {
      kind: 'mobile_pairing_relay_failure',
      preferredConnectionMode: connectionMode,
      failure: relayMintFailure,
      at: new Date().toISOString()
    }
    try {
      await window.api.ui.writeClipboardText(JSON.stringify(payload, null, 2))
      if (mountedRef.current) {
        toast.success(
          translate('auto.components.mobile.MobilePage.diagnosticsCopied', 'Diagnostics copied')
        )
      }
    } catch {
      if (mountedRef.current) {
        toast.error(
          translate(
            'auto.components.mobile.MobilePage.diagnosticsCopyFailed',
            'Failed to copy diagnostics'
          )
        )
      }
    }
  }, [connectionMode, mountedRef, relayMintFailure])

  useMobilePairingQrInvalidation({
    connectionMode,
    localPath: relayLocalPath,
    signedIn,
    pairLoading,
    hasGeneratedRef,
    pairingRequestIdRef,
    setPairQrDataUrl,
    setPairQrSize,
    setPairingUrl,
    setPairingQrError,
    setPairLoading,
    setRelayMintFailure,
    regenerate: (mode, opts) => void generatePairing(opts.rotate, undefined, mode)
  })

  // Back from Step 2 keeps relayMintFailure, so gate on the step that shows it.
  const relayMintFailureShown = stage === 'flow' && stepIdx === 1 && connectionMode === 'automatic'
  useMobileRelayMintRecovery({
    failure: relayMintFailureShown ? relayMintFailure : null,
    busy: pairLoading,
    onRecover: () => void generatePairing(true)
  })

  const loadNetworkInterfaces = useCallback(async () => {
    const requestId = ++networkInterfacesRequestIdRef.current
    const visit = pairingFlowVisit
    if (mountedRef.current) {
      setRefreshingNetworkInterfaces(true)
    }
    try {
      const result = await window.api.mobile.listNetworkInterfaces()
      // Only the latest lookup may move the address; stale selection changes would remint over the advertised offer.
      if (mountedRef.current && requestId === networkInterfacesRequestIdRef.current) {
        setNetworkInterfaces(result.interfaces)
        selectAddressAfterRefresh(result.interfaces)
      }
    } catch {
      // Network list is non-critical; the QR will still mint with default routing.
    } finally {
      // Only the newest request can settle its visit; older completions must not release minting or roll the marker back.
      if (mountedRef.current && requestId === networkInterfacesRequestIdRef.current) {
        setAddressedFlowVisit(visit)
        setRefreshingNetworkInterfaces(false)
      }
    }
  }, [mountedRef, pairingFlowVisit, selectAddressAfterRefresh])

  useEffect(() => {
    if (stage !== 'flow') {
      return
    }
    void loadNetworkInterfaces()
  }, [stage, loadNetworkInterfaces])

  const beforeCustomAddressChange = useCallback(
    async (address: string): Promise<boolean> => {
      if (!canMintMobilePairingOffer({ connectionMode, signedIn })) {
        return true
      }
      try {
        const result = await window.api.mobile.getPairingQR({ address, connectionMode })
        return result.available && result.qrDataUrl !== null
      } catch {
        return false
      }
    },
    [connectionMode, signedIn]
  )

  const copyPairingCode = useCallback(async () => {
    if (!pairingUrl) {
      return
    }
    try {
      await window.api.ui.writeClipboardText(pairingUrl)
      if (mountedRef.current) {
        toast.success(
          translate('auto.components.mobile.MobilePage.3c1f7168bb', 'Pairing code copied')
        )
      }
    } catch (err) {
      console.error('writeClipboardText failed', err)
      if (mountedRef.current) {
        toast.error(
          translate('auto.components.mobile.MobilePage.6a66e38943', 'Failed to copy pairing code')
        )
      }
    }
  }, [mountedRef, pairingUrl])

  // Auto-mint on Step 2 once its prerequisites settle; explicit regeneration owns subsequent mints.
  const canGenerate = canMintMobilePairingOffer({ connectionMode, signedIn })
  useEffect(() => {
    if (stage !== 'flow' || stepIdx !== 1 || hasGeneratedRef.current) {
      return
    }
    // Wait for sign-in or LAN; signed-out Relay must not advertise a local-only QR under the Relay label.
    if (!canGenerate) {
      return
    }
    // Wait for this visit’s address before minting or its replacement could rotate away the just-created credential.
    if (!pairingAddressSettled) {
      return
    }
    void generatePairing(false)
  }, [stage, stepIdx, canGenerate, generatePairing, pairingAddressSettled])

  // Refresh only a code on screen; the old one stays valid for a phone mid-scan.
  const pairingCodeShown = stage === 'flow' && stepIdx === 1 && pairingUrl != null
  usePairingOfferExpiry(pairingCodeShown ? pairExpiresAt : null, () => void generatePairing(false))

  // Clear prior QR state on entry so expired codes cannot flash during the fresh visit.
  const beginPairingVisit = (): void => {
    pairingRequestIdRef.current += 1
    setPairLoading(false)
    setPairingFlowVisit((visit) => visit + 1)
    hasGeneratedRef.current = false
    setPairQrDataUrl(null)
    setPairQrSize(null)
    setPairingUrl(null)
    setPairingQrError(false)
    setRelayMintFailure(null)
  }

  const enterFlow = (): void => {
    beginPairingVisit()
    showFirstPairingFlow()
  }

  const pairAnotherDevice = (): void => {
    beginPairingVisit()
    showPairAnotherDeviceFlow()
  }

  const handleContinue = (): void => {
    if (stepIdx === 0) {
      setStepIdx(1)
    }
  }

  const toggleMobileSidebarButton = useCallback(() => {
    const nextShowMobileButton = !showMobileButton
    setRailDestinationShown('mobile', nextShowMobileButton)
    if (!nextShowMobileButton) {
      toast.message(
        translate(
          'auto.components.mobile.MobilePageToolbar.e1c7b4a92d',
          'Configure in Settings > Mobile.'
        )
      )
    }
  }, [showMobileButton])

  useMobilePageEscape(closeMobilePage)

  // Show address waiting as busy separately from pairLoading, or a mode switch could regenerate before address resolution.
  const awaitingPairingAddress =
    stage === 'flow' && stepIdx === 1 && canGenerate && !pairingAddressSettled

  return (
    <MobilePageContent
      closeMobilePage={closeMobilePage}
      copyInstallUrl={() => void copyInstallUrl()}
      copyPairingCode={() => void copyPairingCode()}
      devices={devices}
      enterFlow={enterFlow}
      generatePairing={(rotate) => void generatePairing(rotate)}
      canGeneratePairing={canGenerate}
      handleAddressChange={handleAddressChange}
      customAddresses={customAddresses}
      selectedAddressIsCustom={selectedAddressIsCustom}
      onCustomAddressSelect={handleCustomAddressSelect}
      onCustomAddressRemove={handleCustomAddressRemove}
      beforeCustomAddressChange={beforeCustomAddressChange}
      handleBack={handleBack}
      handleContinue={handleContinue}
      installQrUrl={installQrUrl}
      loadNetworkInterfaces={() => void loadNetworkInterfaces()}
      networkInterfaces={networkInterfaces}
      openAndroidInstallGuide={openAndroidInstallGuide}
      openInstallUrl={openInstallUrl}
      pairAnotherDevice={pairAnotherDevice}
      pairLoading={pairLoading || awaitingPairingAddress}
      connectionMode={connectionMode}
      handleConnectionModeChange={handleConnectionModeChange}
      pairQrDataUrl={pairQrDataUrl}
      pairQrSize={pairQrSize}
      pairingUrl={pairingUrl}
      pairingEndpoint={pairingEndpoint}
      pairingQrError={pairingQrError}
      relayMintFailure={
        connectionMode === 'automatic' && pairQrDataUrl == null ? relayMintFailure : null
      }
      onUseLan={() => handleConnectionModeChange('local-only')}
      onRetryRelay={() => void generatePairing(true)}
      onCopyRelayDiagnostics={() => void copyRelayDiagnostics()}
      platform={platform}
      refreshingNetworkInterfaces={refreshingNetworkInterfaces}
      revokeDevice={(id) => void revokeDevice(id)}
      revokingDeviceIds={revokingDeviceIds}
      selectedAddress={selectedAddress}
      setPlatform={setPlatform}
      showMobileButton={showMobileButton}
      showPairedDevices={showPairedDevices}
      stage={stage}
      stepIdx={stepIdx}
      toggleMobileSidebarButton={toggleMobileSidebarButton}
    />
  )
}
