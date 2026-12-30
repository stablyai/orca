import { useEffect, useRef, useState } from 'react'
import type { PairedMobileDevice } from '@/components/mobile/paired-mobile-devices'
import { usePairingOfferExpiry } from '@/components/mobile/use-pairing-offer-expiry'
import { useMobilePairingDevicePolling } from './mobile-pairing-device-polling'

export function useUsedPairingCodeReplacement({
  deviceId,
  expiresAt,
  devices,
  loading,
  loadDevices,
  restoreOnReady = false,
  refresh
}: {
  deviceId: string | null
  expiresAt: number | null
  devices: readonly PairedMobileDevice[] | null
  loading: boolean
  loadDevices: () => Promise<void>
  restoreOnReady?: boolean
  refresh: (fromExpiry: boolean) => Promise<void>
}): boolean {
  const previous = useRef(devices)
  const [scan, setScan] = useState<{ deviceId: string } | null>(null)
  useEffect(() => {
    const before = previous.current
    previous.current = devices
    if (!deviceId || !devices || !before || devices === before) {
      return
    }
    // The paired phone can have a new ID and replace an existing row in the same poll.
    const known = new Set(before.map((device) => device.deviceId))
    if (devices.some((device) => !device.signedIn && !known.has(device.deviceId))) {
      setScan({ deviceId })
    }
  }, [deviceId, devices])

  const used = scan !== null && scan.deviceId === deviceId
  useMobilePairingDevicePolling({ enabled: deviceId !== null && !used, loadDevices })
  const due = deviceId === null || loading ? null : used ? 0 : expiresAt
  usePairingOfferExpiry(
    due,
    () => {
      // A second phone can pair before the host returns the same offer.
      void refresh(!used).finally(() => setScan((current) => (current === scan ? null : current)))
    },
    undefined,
    restoreOnReady
  )
  return used
}
