import { usePairedMobileDevices } from '../../mobile/paired-mobile-devices'
import { RemoteAccessDisabledNotice } from '../../remote-access/RemoteAccessDisabledNotice'
import { MobilePairedDevicesSection } from './pairing/MobilePairedDevicesSection'
import { useMobilePairedDeviceRevocation } from './pairing/use-mobile-paired-device-revocation'

/** Settings > Mobile when policy disables remote access: no pairing, but paired phones can still be removed. */
export function RestrictedMobilePane(): React.JSX.Element {
  const { devices, refresh } = usePairedMobileDevices()
  const revokeDevice = useMobilePairedDeviceRevocation(refresh)
  return (
    <>
      <div className="py-4">
        <RemoteAccessDisabledNotice />
      </div>
      <div className="py-4">
        <MobilePairedDevicesSection
          devices={devices}
          hasQrCode={false}
          onRevokeDevice={(deviceId) => void revokeDevice(deviceId)}
        />
      </div>
    </>
  )
}
