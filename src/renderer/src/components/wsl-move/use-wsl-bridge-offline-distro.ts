import { useAppStore } from '@/store'
import {
  selectWslBridgeOfflineLocalPath,
  selectWslBridgeOfflineRepoDistro,
  wslBridgeOfflineMappedDistro,
  type WslBridgeOfflineOwner
} from './wsl-bridge-offline'
import { useWslMappedDriveShare } from './wsl-mapped-drive-share-store'

/**
 * The distro of an offline bridge project: a `\\wsl.localhost` path, or a drive letter mapped into
 * a distro (as main decides it). The drive answer is main's stored classification; asking for it
 * never reads the drive, and only a drive-letter project asks, only while the bridge is offline.
 */
export function useWslBridgeOfflineDistro(owner: WslBridgeOfflineOwner | null): string | null {
  const unc = useAppStore((s) => (owner ? selectWslBridgeOfflineRepoDistro(s, owner) : null))
  const drivePath = useAppStore((s) =>
    owner && !unc ? selectWslBridgeOfflineLocalPath(s, owner) : null
  )
  const share = useWslMappedDriveShare(drivePath)
  return unc ?? wslBridgeOfflineMappedDistro(drivePath, share)
}
