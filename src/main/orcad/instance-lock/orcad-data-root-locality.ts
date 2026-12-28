// Judge legacy machine-less lock records by PID only on local disks; shared homes may belong to other hosts.
import { statfsSync } from 'node:fs'
import process from 'node:process'
import { isLinuxLocalFilesystem } from '../../filesystem/linux-local-filesystem'

export function orcadDataRootIsOnLocalDisk(
  dataRoot: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform === 'win32') {
    // Device-prefixed drive paths are local; other UNC paths are shares. Mapped drives rely on writer MachineGuid.
    return !/^[\\/]{2}/u.test(dataRoot) || /^[\\/]{2}[?.][\\/][a-z]:/iu.test(dataRoot)
  }
  try {
    return filesystemTypeIsLocalDisk(
      platform,
      statfsSync(dataRoot).type,
      () => statfsSync('/').type
    )
  } catch {
    return false
  }
}

export function filesystemTypeIsLocalDisk(
  platform: string,
  type: number,
  rootType: () => number | null
): boolean {
  if (platform === 'linux') {
    return isLinuxLocalFilesystem(type)
  }
  // macOS assigns type numbers per loaded driver; match the local boot volume’s type.
  return platform === 'darwin' && type === rootType()
}
