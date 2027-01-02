import { useCallback } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  toastPhoneNotRemoved,
  toastPhoneRemoved,
  useConfirmPhoneRemoval
} from '../../../mobile/phone-removal'
import {
  getPairedMobileDevicesSnapshot,
  replacePairedMobileDevices
} from '../../../mobile/paired-mobile-devices'

export function useMobilePairedDeviceRevocation(
  refreshDevices: (options: { force: true }) => Promise<unknown>
): (deviceId: string) => Promise<void> {
  const mountedRef = useMountedRef()
  const confirmRemoval = useConfirmPhoneRemoval()
  return useCallback(
    async (deviceId: string) => {
      if (!(await confirmRemoval(getPairedMobileDevicesSnapshot(), deviceId))) {
        return
      }
      try {
        const { revoked, alreadyRevoked, ...signOut } = await window.api.mobile.revokeDevice({
          deviceId
        })
        // Neither flag means the phone is still paired; do not announce successful revocation.
        if (!revoked && !alreadyRevoked) {
          throw new Error('mobile.revokeDevice returned revoked=false')
        }
        try {
          // Re-read authoritative devices because another phone may have paired meanwhile.
          await refreshDevices({ force: true })
        } catch (err) {
          console.error('mobile.listDevices failed after revoke', err)
          const nextDevices = getPairedMobileDevicesSnapshot().filter(
            (d) => d.deviceId !== deviceId
          )
          replacePairedMobileDevices(nextDevices)
        }
        if (mountedRef.current) {
          toastPhoneRemoved(signOut)
        }
      } catch {
        if (mountedRef.current) {
          toastPhoneNotRemoved()
        }
      }
    },
    [confirmRemoval, mountedRef, refreshDevices]
  )
}
