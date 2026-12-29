import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { refreshBotHostOrcaAccount, useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { translate } from '@/i18n/i18n'
import { encodePairingQrDataUrl } from '@/lib/remote-pairing/pairing-qr-data-url'
import { useMobilePairingDevicePolling } from '../../../mobile/pairing/mobile-pairing-device-polling'
import { useUsedPairingCodeReplacement } from '../../../mobile/pairing/use-used-pairing-code-replacement'
import { usePairingOfferExpiry } from '../../../mobile/use-pairing-offer-expiry'
import type { PairedMobileDevice } from '../../../mobile/paired-mobile-devices'
import {
  toastPhoneNotRemoved,
  toastPhoneRemoved,
  useConfirmPhoneRemoval
} from '../../../mobile/phone-removal'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { MobilePairingConnectionMode } from '../../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import {
  PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
  PAIRED_DESKTOP_LIST_MOBILE_METHOD,
  PAIRED_DESKTOP_REVOKE_MOBILE_METHOD
} from '../../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import type { MobileRelayMintFailure } from '../../../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'

const MAX_SAME_EXPIRY_RETRIES = 2
const SAME_EXPIRY_RETRY_LEAD_MS = 95_000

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
  const [devicesLoaded, setDevicesLoaded] = useState(false)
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
      const result = await callRuntimeRpc<
        RpcResultByMethod[typeof PAIRED_DESKTOP_LIST_MOBILE_METHOD]
      >({ kind: 'environment', environmentId }, PAIRED_DESKTOP_LIST_MOBILE_METHOD, null)
      if (mountedRef.current) {
        setDevicesLoaded(true)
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
        const result = await callRuntimeRpc(
          { kind: 'environment', environmentId },
          PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
          { connectionMode: mode, ...(opts.rotate ? { rotate: true } : {}) }
        )
        if (!isActive()) {
          return
        }
        if (result.available) {
          const encoded = await encodePairingQrDataUrl(result.pairingUrl)
          if (!isActive()) {
            return
          }
          const prevExpiry = lastOfferExpiryRef.current
          const unchanged =
            opts.fromExpiry === true &&
            prevExpiry != null &&
            result.offerExpiresAt != null &&
            result.offerExpiresAt <= prevExpiry
          const qrExpiresAt = unchanged
            ? sameExpiryRetriesRef.current < MAX_SAME_EXPIRY_RETRIES
              ? ((sameExpiryRetriesRef.current += 1), Date.now() + SAME_EXPIRY_RETRY_LEAD_MS)
              : null
            : ((sameExpiryRetriesRef.current = 0),
              (lastOfferExpiryRef.current = result.offerExpiresAt))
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

  const confirmRemoval = useConfirmPhoneRemoval()
  const revokeDevice = useCallback(
    async (deviceId: string) => {
      if (!(await confirmRemoval(devices, deviceId))) {
        return
      }
      try {
        const res = await callRuntimeRpc(
          { kind: 'environment', environmentId },
          PAIRED_DESKTOP_REVOKE_MOBILE_METHOD,
          { deviceId }
        )
        if (res.status === 'revoked') {
          toastPhoneRemoved()
          await loadDevices()
        } else {
          toastPhoneNotRemoved()
        }
      } catch {
        toastPhoneNotRemoved()
      }
    },
    [confirmRemoval, devices, environmentId, loadDevices]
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
  useUsedPairingCodeReplacement(
    connected && capable ? (offer?.pairingUrl ?? null) : null,
    devicesLoaded ? devices.length : null,
    () => void generateOffer()
  )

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
