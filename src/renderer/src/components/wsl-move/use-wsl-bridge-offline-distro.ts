import { useAppStoreKey } from '@/store/use-app-store-keys'
import { wslUncPathSubject, type WslUncPathSubject } from '../../../../shared/file-access/wsl-paths'
import {
  selectWslBridgeOfflineLocalPath,
  selectWslBridgeOfflineRepoDistro,
  selectWslBridgeOfflineWorkspaceDistro,
  wslBridgeOfflineMappedDistro,
  type WslBridgeOfflineOwner
} from './wsl-bridge-offline'
import { useWslMappedDriveShare, wslMappedDriveLetterOf } from './wsl-mapped-drive-share-store'

/**
 * The distro of an offline bridge project: a `\\wsl.localhost` path, or a drive letter mapped into
 * a distro (as main decides it). The drive answer is main's stored classification; asking for it
 * never reads the drive, and only a drive-letter project asks, only while the bridge is offline.
 */
export function useWslBridgeOfflineSubject(
  owner: WslBridgeOfflineOwner | null
): WslUncPathSubject | null {
  const unc = useAppStoreKey('wslBridgeOffline', (wslBridgeOffline) =>
    owner ? selectWslBridgeOfflineRepoDistro({ wslBridgeOffline }, owner) : null
  )
  const drivePath = useAppStoreKey('wslBridgeOffline', (wslBridgeOffline) =>
    owner && !unc ? selectWslBridgeOfflineLocalPath({ wslBridgeOffline }, owner) : null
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

/** The distro a Windows-drive project's workspace sits inside while the bridge is offline. */
export function useWslBridgeOfflineWorkspaceDistro(
  repo: WslBridgeOfflineOwner,
  path: string
): string | null {
  // Only a local project asks for its drive letters' shares, only while the bridge is offline.
  const projectPath = useAppStoreKey('wslBridgeOffline', (wslBridgeOffline) =>
    selectWslBridgeOfflineLocalPath({ wslBridgeOffline }, repo)
  )
  const ownerShare = useWslMappedDriveShare(projectPath)
  const sameDrive =
    projectPath && wslMappedDriveLetterOf(projectPath) === wslMappedDriveLetterOf(path)
  const distinctShare = useWslMappedDriveShare(projectPath && !sameDrive ? path : null)
  return projectPath
    ? selectWslBridgeOfflineWorkspaceDistro({ wslBridgeOffline: true }, repo, path, {
        owner: ownerShare,
        workspace: sameDrive ? ownerShare : distinctShare
      })
    : null
}
