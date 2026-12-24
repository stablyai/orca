import { useBotHostHas } from '@/lib/bot-host-status'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import { usePairedMobileDevices, type PairedMobileDevice } from '../../mobile/paired-mobile-devices'
import { RemoteAccessDisabledNotice } from '../../remote-access/RemoteAccessDisabledNotice'
import { MobilePairedDevicesSection } from './pairing/MobilePairedDevicesSection'
import { useMobilePairedDeviceRevocation } from './pairing/use-mobile-paired-device-revocation'
import { useRemoteMobilePairing } from './pairing/use-remote-mobile-pairing'

/** Settings > Mobile when policy disables remote access: no pairing, but paired phones can still be removed. */
export function RestrictedMobilePane(): React.JSX.Element {
  const { devices, refresh } = usePairedMobileDevices()
  const revokeDevice = useMobilePairedDeviceRevocation(refresh)
  return <RestrictedDevices devices={devices} onRevoke={(id) => void revokeDevice(id)} />
}

/** The same for a selected SSH or WSL host: its own phones, never this computer's. */
export function RestrictedRemoteMobilePane({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element {
  const connected = useRuntimeHostStatusSelector(environmentId, (entry) =>
    isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))
  )
  const capable = useBotHostHas(
    toRuntimeExecutionHostId(environmentId),
    PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY
  )
  const { devices, revokeDevice } = useRemoteMobilePairing({ environmentId, capable, connected })
  // Unread is not empty: an offline host's phones are unknown.
  return (
    <RestrictedDevices
      devices={connected && capable ? devices : null}
      onRevoke={(id) => void revokeDevice(id)}
    />
  )
}

function RestrictedDevices({
  devices,
  onRevoke
}: {
  devices: readonly PairedMobileDevice[] | null
  onRevoke: (deviceId: string) => void
}): React.JSX.Element {
  return (
    <>
      <div className="py-4">
        <RemoteAccessDisabledNotice />
      </div>
      {devices ? (
        <div className="py-4">
          <MobilePairedDevicesSection
            devices={devices}
            hasQrCode={false}
            onRevokeDevice={onRevoke}
          />
        </div>
      ) : null}
    </>
  )
}
