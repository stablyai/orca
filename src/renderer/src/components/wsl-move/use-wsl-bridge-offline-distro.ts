import { useAppStore } from '@/store'
import { wslUncPathSubject } from '../../../../shared/file-access/wsl-paths'
import {
  selectWslBridgeOfflineLocalPath,
  selectWslBridgeOfflineRepoDistro,
  wslBridgeOfflineMappedDistro,
  type WslBridgeOfflineOwner
} from './wsl-bridge-offline'
import { useWslMappedDriveShare } from './wsl-mapped-drive-share-store'

/** An offline project's distro; `drive` for a Windows drive seen through it, which opens at its drive path. */
export type WslBridgeOfflineSubject = { distro: string; drive: boolean }

/**
 * The distro of an offline bridge project: a `\\wsl.localhost` path, or a drive letter mapped into
 * a distro (as main decides it). The drive answer is main's stored classification; asking for it
 * never reads the drive, and only a drive-letter project asks, only while the bridge is offline.
 */
export function useWslBridgeOfflineSubject(
  owner: WslBridgeOfflineOwner | null
): WslBridgeOfflineSubject | null {
  const unc = useAppStore((s) => (owner ? selectWslBridgeOfflineRepoDistro(s, owner) : null))
  const drivePath = useAppStore((s) =>
    owner && !unc ? selectWslBridgeOfflineLocalPath(s, owner) : null
  )
  const share = useWslMappedDriveShare(drivePath)
  if (unc) {
    return {
      distro: unc,
      drive: owner?.path ? wslUncPathSubject(owner.path)?.drive === true : false
    }
  }
  const mapped = wslBridgeOfflineMappedDistro(drivePath, share)
  return mapped ? { distro: mapped, drive: false } : null
}
