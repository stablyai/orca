import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { refreshBotHostOrcaAccount, useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { translate } from '@/i18n/i18n'
import { useMobilePairingDevicePolling } from '../../../mobile/pairing/mobile-pairing-device-polling'
import { usePairingOfferExpiry } from '../../../mobile/use-pairing-offer-expiry'
import type { PairedMobileDevice } from '../../../mobile/paired-mobile-devices'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { MobilePairingConnectionMode } from '../../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import {
  PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
  PAIRED_DESKTOP_LIST_MOBILE_METHOD,
  PAIRED_DESKTOP_REVOKE_MOBILE_METHOD,
  type PairedDesktopListMobileResult,
  type PairedDesktopMobileOfferResult,
  type PairedDesktopRevokeMobileResult
} from '../../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import type { MobileRelayMintFailure } from '../../../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'

const MAX_SAME_EXPIRY_RETRIES = 2
const SAME_EXPIRY_RETRY_LEAD_MS = 95_000

async function encodeQrInRenderer(
  pairingUrl: string
): Promise<{ qrDataUrl: string | null; qrSize: number | null }> {
  try {
    const { default: QRCode } = await import('qrcode')
    const qrCode = QRCode.create(pairingUrl, { errorCorrectionLevel: 'M' })
    const qrSize = Math.min(256, Math.max(192, (qrCode.modules.size + 4) * 4))
    const qrDataUrl = await QRCode.toDataURL(pairingUrl, {
      errorCorrectionLevel: 'M',
      width: qrSize,
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' }
    })
    return { qrDataUrl, qrSize }
  } catch {
    return { qrDataUrl: null, qrSize: null }
  }
}

export type RemoteMobileOfferUnavailable = {
  reason: string
  guidance: string
  relayFailure?: MobileRelayMintFailure
}

type QrOfferState = {
  qrDataUrl: string | null
  qrSize: number | null
  pairingUrl: string
  qrExpiresAt: number | null
  direct: boolean
  qrError: boolean
}

export function useRemoteMobilePairing(args: {
  environmentId: string
  capable: boolean
  connected: boolean
}) {
  const { environmentId, capable, connected } = args
  const hostId = toRuntimeExecutionHostId(environmentId)
  const mountedRef = useMountedRef()
  const [connectionMode, setConnectionMode] = useState<MobilePairingConnectionMode>('automatic')
  const [offer, setOffer] = useState<QrOfferState | null>(null)
  const [unavailable, setUnavailable] = useState<RemoteMobileOfferUnavailable | null>(null)
  const [loading, setLoading] = useState(false)
  const [devices, setDevices] = useState<PairedMobileDevice[]>([])
  const [deviceCountAtQr, setDeviceCountAtQr] = useState<number | null>(null)
  const requestIdRef = useRef(0)
  const lastOfferExpiryRef = useRef<number | null>(null)
  const sameExpiryRetriesRef = useRef(0)
  const liveRef = useRef({ connected, capable, deviceCount: 0 })
  const account = useBotHostOrcaAccount(hostId, capable && connected)
  const prevAccountStateRef = useRef(account?.state)

  const live = connected && capable
  const [wasLive, setWasLive] = useState(live)
  if (wasLive !== live) {
    setWasLive(live)
    if (!live) {
      setOffer(null)
      setUnavailable(null)
      setLoading(false)
      setDeviceCountAtQr(null)
    }
  }

  useEffect(() => {
    liveRef.current = { connected, capable, deviceCount: devices.length }
    if (!connected || !capable) {
      requestIdRef.current += 1
      lastOfferExpiryRef.current = null
      sameExpiryRetriesRef.current = 0
    }
  }, [connected, capable, devices.length])

  const clearOffer = useCallback(() => {
    requestIdRef.current += 1
    lastOfferExpiryRef.current = null
    sameExpiryRetriesRef.current = 0
    setOffer(null)
    setUnavailable(null)
    setLoading(false)
    setDeviceCountAtQr(null)
  }, [])

  const loadDevices = useCallback(async () => {
    if (!capable || !connected) {
      return
    }
    try {
      const result = await callRuntimeRpc<PairedDesktopListMobileResult>(
        { kind: 'environment', environmentId },
        PAIRED_DESKTOP_LIST_MOBILE_METHOD,
        null
      )
      if (mountedRef.current) {
        setDevices(
          result.devices.map((d) => ({
            deviceId: d.deviceId,
            name: d.name,
            pairedAt: d.pairedAt,
            lastSeenAt: d.lastSeenAt ?? 0
          }))
        )
      }
    } catch {
      // Device-list failure must not block pairing.
    }
  }, [capable, connected, environmentId, mountedRef])

  useEffect(() => {
    if (capable && connected) {
      void loadDevices()
    }
  }, [capable, connected, loadDevices])

  const generateOffer = useCallback(
    async (
      opts: { rotate?: boolean; mode?: MobilePairingConnectionMode; fromExpiry?: boolean } = {}
    ) => {
      if (!capable || !connected) {
        return
      }
      const mode = opts.mode ?? connectionMode
      const requestId = ++requestIdRef.current
      setLoading(true)
      setUnavailable(null)
      const isActive = () =>
        mountedRef.current &&
        requestId === requestIdRef.current &&
        liveRef.current.connected &&
        liveRef.current.capable
      try {
        const result = await callRuntimeRpc<PairedDesktopMobileOfferResult>(
          { kind: 'environment', environmentId },
          PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
          { connectionMode: mode, ...(opts.rotate ? { rotate: true } : {}) }
        )
        if (!isActive()) {
          return
        }
        if (result.available) {
          const encoded = await encodeQrInRenderer(result.pairingUrl)
          if (!isActive()) {
            return
          }
          const prevExpiry = lastOfferExpiryRef.current
          const unchanged =
            opts.fromExpiry === true &&
            prevExpiry != null &&
            result.offerExpiresAt != null &&
            result.offerExpiresAt <= prevExpiry
          let qrExpiresAt = result.offerExpiresAt
          if (unchanged && sameExpiryRetriesRef.current < MAX_SAME_EXPIRY_RETRIES) {
            sameExpiryRetriesRef.current += 1
            qrExpiresAt = Date.now() + SAME_EXPIRY_RETRY_LEAD_MS
          } else if (!unchanged) {
            sameExpiryRetriesRef.current = 0
            lastOfferExpiryRef.current = result.offerExpiresAt
          }
          setOffer({
            qrDataUrl: encoded.qrDataUrl,
            qrSize: encoded.qrSize,
            pairingUrl: result.pairingUrl,
            qrExpiresAt,
            direct: result.direct,
            qrError: encoded.qrDataUrl === null
          })
          setUnavailable(null)
          setDeviceCountAtQr(liveRef.current.deviceCount)
          void loadDevices()
        } else {
          setOffer(null)
          setDeviceCountAtQr(null)
          setUnavailable({
            reason: result.reason,
            guidance: result.guidance,
            relayFailure: result.relayFailure
          })
          if (result.relayFailure?.code === 'relay_signed_out') {
            void refreshBotHostOrcaAccount(hostId, { fresh: true })
          }
        }
        if (mountedRef.current && requestId === requestIdRef.current) {
          setLoading(false)
        }
      } catch {
        if (mountedRef.current && requestId === requestIdRef.current) {
          setOffer(null)
          setDeviceCountAtQr(null)
          setLoading(false)
          toast.error(
            translate(
              'auto.components.settings.MobilePane.e3c427e020',
              'Failed to generate QR code'
            )
          )
        }
      }
    },
    [capable, connected, connectionMode, environmentId, hostId, loadDevices, mountedRef]
  )

  const changeConnectionMode = useCallback(
    (nextMode: MobilePairingConnectionMode) => {
      if (nextMode === connectionMode) {
        return
      }
      setConnectionMode(nextMode)
      clearOffer()
    },
    [clearOffer, connectionMode]
  )

  const revokeDevice = useCallback(
    async (deviceId: string) => {
      try {
        const res = await callRuntimeRpc<PairedDesktopRevokeMobileResult>(
          { kind: 'environment', environmentId },
          PAIRED_DESKTOP_REVOKE_MOBILE_METHOD,
          { deviceId }
        )
        if (res.status === 'revoked') {
          toast.success(
            translate('auto.components.settings.MobilePane.2e3dd0bc29', 'Device revoked')
          )
          await loadDevices()
        } else {
          toast.error(
            translate('auto.components.settings.MobilePane.870e1b5ca5', 'Failed to revoke device')
          )
        }
      } catch {
        toast.error(
          translate('auto.components.settings.MobilePane.870e1b5ca5', 'Failed to revoke device')
        )
      }
    },
    [environmentId, loadDevices]
  )

  // Auto-retry once the host finishes signing in, or clear an automatic offer on sign-out.
  useEffect(() => {
    const prev = prevAccountStateRef.current
    prevAccountStateRef.current = account?.state
    if (connectionMode !== 'automatic') {
      return
    }
    if (prev === 'signed-in' && account?.state !== 'signed-in') {
      // Drop any displayed offer without erasing a relay_signed_out recovery notice.
      requestIdRef.current += 1
      setOffer(null)
      setLoading(false)
      setDeviceCountAtQr(null)
      return
    }
    if (
      prev !== 'signed-in' &&
      account?.state === 'signed-in' &&
      unavailable?.relayFailure?.code === 'relay_signed_out'
    ) {
      void generateOffer({ rotate: true })
    }
  }, [account?.state, clearOffer, connectionMode, generateOffer, unavailable])

  usePairingOfferExpiry(
    connected && capable ? (offer?.qrExpiresAt ?? null) : null,
    () => void generateOffer({ fromExpiry: true })
  )

  useMobilePairingDevicePolling({
    deviceCountAtQr: offer != null && connected && capable ? deviceCountAtQr : null,
    currentDeviceCount: devices.length,
    loadDevices
  })

  return {
    connectionMode,
    changeConnectionMode,
    qrDataUrl: offer?.qrDataUrl ?? null,
    qrSize: offer?.qrSize ?? null,
    pairingUrl: offer?.pairingUrl ?? null,
    qrExpiresAt: offer?.qrExpiresAt ?? null,
    direct: offer?.direct ?? true,
    qrError: offer?.qrError ?? false,
    unavailable,
    loading,
    devices,
    generateOffer,
    revokeDevice
  }
}
