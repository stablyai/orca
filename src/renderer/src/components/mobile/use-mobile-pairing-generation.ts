import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  canMintMobilePairingOffer,
  type MobilePairingConnectionMode
} from '../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'

type MutableRef<T> = { current: T }

/** Mint through one guarded path: signed-out Relay cannot degrade to a mislabeled local-only QR; Relay failures clear the code. */
export function useMobilePairingGeneration(params: {
  connectionMode: MobilePairingConnectionMode
  /** Relay only: false mints a code with no direct address, keeping the listener on loopback. */
  localPath: boolean
  signedIn: boolean
  selectedAddress: string | undefined
  mountedRef: MutableRef<boolean>
  hasGeneratedRef: MutableRef<boolean>
  pairingRequestIdRef: MutableRef<number>
  setPairQrDataUrl: (value: string | null) => void
  setPairQrSize: (value: number | null) => void
  setPairingUrl: (value: string | null) => void
  setPairExpiresAt: (value: number | null) => void
  setPairingEndpoint: (value: string | null) => void
  setPairingQrError: (value: boolean) => void
  setPairLoading: (value: boolean) => void
  setRelayMintFailure: (value: MobileRelayMintFailure | null) => void
  /** Re-read on a Relay mint failure: a revoked session is the likeliest cause. */
  refreshAuthStatus: () => void
}): {
  generatePairing: (
    rotate: boolean | 'if-current',
    addressOverride?: string,
    connectionModeOverride?: MobilePairingConnectionMode
  ) => Promise<void>
} {
  const {
    connectionMode,
    localPath,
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
  } = params

  const displayedDeviceId = useRef<string | undefined>(undefined)
  const generatePairing = useCallback(
    async (
      rotate: boolean | 'if-current',
      addressOverride?: string,
      connectionModeOverride?: MobilePairingConnectionMode
    ) => {
      const preferredMode = connectionModeOverride ?? connectionMode
      if (!canMintMobilePairingOffer({ connectionMode: preferredMode, signedIn })) {
        return
      }
      const requestId = ++pairingRequestIdRef.current
      hasGeneratedRef.current = true
      if (mountedRef.current) {
        setPairLoading(true)
      }
      try {
        const address = addressOverride ?? selectedAddress
        const result = await window.api.mobile.getPairingQR({
          ...(address ? { address } : {}),
          connectionMode: preferredMode,
          ...(localPath ? {} : { localPath: false }),
          ...(rotate === true ? { rotate: true } : {}),
          ...(rotate === 'if-current' ? { rotateFromDeviceId: displayedDeviceId.current } : {})
        })
        if (requestId !== pairingRequestIdRef.current) {
          return
        }
        if (result.available) {
          if (mountedRef.current) {
            displayedDeviceId.current = result.deviceId
            setPairQrDataUrl(result.qrDataUrl)
            setPairQrSize(result.qrSize)
            setPairingUrl(result.pairingUrl)
            setPairExpiresAt(result.expiresAt ?? null)
            setPairingEndpoint(result.endpoint)
            setPairingQrError(result.qrDataUrl === null)
            setRelayMintFailure(null)
          }
        } else if (mountedRef.current) {
          // Why: keep hasGenerated so step-2 auto-mint does not loop on failure.
          setPairQrDataUrl(null)
          setPairQrSize(null)
          setPairingUrl(null)
          setPairExpiresAt(null)
          setPairingEndpoint(null)
          setPairingQrError(false)
          if (result.reason === 'relay_mint_failed' && result.relayFailure) {
            setRelayMintFailure(result.relayFailure)
            refreshAuthStatus()
          } else {
            setRelayMintFailure(null)
            toast.error(
              result.guidance ??
                translate(
                  'auto.components.mobile.MobilePage.4c8bd11c1a',
                  'Failed to generate pairing code'
                )
            )
          }
        }
      } catch {
        if (mountedRef.current && requestId === pairingRequestIdRef.current) {
          hasGeneratedRef.current = false
          setPairQrDataUrl(null)
          setPairQrSize(null)
          setPairingUrl(null)
          setPairExpiresAt(null)
          setPairingEndpoint(null)
          setPairingQrError(false)
          setRelayMintFailure(null)
          toast.error(
            translate(
              'auto.components.mobile.MobilePage.4c8bd11c1a',
              'Failed to generate pairing code'
            )
          )
        }
      } finally {
        if (mountedRef.current && requestId === pairingRequestIdRef.current) {
          setPairLoading(false)
        }
      }
    },
    [
      connectionMode,
      hasGeneratedRef,
      localPath,
      mountedRef,
      pairingRequestIdRef,
      refreshAuthStatus,
      selectedAddress,
      setPairLoading,
      setPairQrDataUrl,
      setPairQrSize,
      setPairingUrl,
      setPairExpiresAt,
      setPairingEndpoint,
      setPairingQrError,
      setRelayMintFailure,
      signedIn
    ]
  )

  return { generatePairing }
}
