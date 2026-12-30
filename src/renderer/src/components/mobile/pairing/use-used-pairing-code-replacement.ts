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
  refresh
}: {
  deviceId: string | null
  expiresAt: number | null
  devices: readonly PairedMobileDevice[] | null
  loading: boolean
  loadDevices: () => Promise<void>
  refresh: (fromExpiry: boolean) => Promise<void>
}): boolean {
  const previous = useRef(devices)
  const [usedId, setUsedId] = useState<string | null>(null)
  useEffect(() => {
    const before = previous.current
    previous.current = devices
    if (!deviceId || !devices || !before || devices === before) {
      return
    }
    // The paired phone can have a new ID and replace an existing row in the same poll.
    const known = new Set(before.map((device) => device.deviceId))
    if (devices.some((device) => !device.signedIn && !known.has(device.deviceId))) {
      setUsedId(deviceId)
    }
  }, [deviceId, devices])

  const used = deviceId !== null && usedId === deviceId
  useMobilePairingDevicePolling({ enabled: deviceId !== null && !used, loadDevices })
  const due = deviceId === null || loading ? null : used ? 0 : expiresAt
  usePairingOfferExpiry(due, () => {
    void refresh(!used).finally(() =>
      setUsedId((current) => (current === deviceId ? null : current))
    )
  })
  return used
}
