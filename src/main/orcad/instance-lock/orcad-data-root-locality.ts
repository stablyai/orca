// Judge legacy machine-less lock records by PID only on local disks; shared homes may belong to other hosts.
import { readFileSync, realpathSync, statfsSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'

const V9FS_MAGIC = 0x01021997

// Local disk/memory filesystem IDs from linux/magic.h.
const LINUX_LOCAL_FILESYSTEM_MAGICS = new Set([
  0xef53, // ext2/3/4
  0x58465342, // xfs
  0x9123683e, // btrfs
  0x2fc12fc1, // zfs
  0xca451a4e, // bcachefs
  0xf2f52010, // f2fs
  0x3153464a, // jfs
  0x52654973, // reiserfs
  0x3434, // nilfs
  0x01021994, // tmpfs
  0x858458f6, // ramfs
  0x794c7630, // overlayfs
  0xf15f, // ecryptfs
  0x4d44, // vfat
  0x2011bab0, // exfat
  0x482b // hfsplus
])

function decodeMountInfoPath(value: string): string {
  return value.replace(/\\([0-7]{3})/gu, (_, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8))
  )
}

/** gVisor's runsc home is a gofer 9p mount (`9p none ... trans=fd`), backed by the sandboxed local fs. */
export function isGvisorGofer9pMount(dataRoot: string, mountInfo: string): boolean {
  const target = resolve(dataRoot)
  let bestMountPoint: string | undefined
  let bestIsGofer = false
  for (const line of mountInfo.split('\n')) {
    const separator = line.indexOf(' - ')
    if (separator === -1) {
      continue
    }
    const mountFields = line.slice(0, separator).split(' ')
    const fsFields = line.slice(separator + 3).split(' ')
    const mountPointField = mountFields[4]
    if (!mountPointField) {
      continue
    }
    const mountPoint = decodeMountInfoPath(mountPointField)
    const prefix = mountPoint === '/' ? '/' : mountPoint.replace(/\/+$/u, '')
    if (target !== prefix && !target.startsWith(prefix === '/' ? '/' : `${prefix}/`)) {
      continue
    }
    // A later record covering the same path is a stacked mount visible above the earlier one.
    if (bestMountPoint !== undefined && prefix.length < bestMountPoint.length) {
      continue
    }
    const [fstype, source, superOptions = ''] = fsFields
    bestMountPoint = prefix
    bestIsGofer =
      fstype === '9p' && source === 'none' && superOptions.split(',').includes('trans=fd')
  }
  return bestIsGofer
}

export function orcadDataRootIsOnLocalDisk(
  dataRoot: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform === 'win32') {
    // Device-prefixed drive paths are local; other UNC paths are shares. Mapped drives rely on writer MachineGuid.
    return !/^[\\/]{2}/u.test(dataRoot) || /^[\\/]{2}[?.][\\/][a-z]:/iu.test(dataRoot)
  }
  try {
    // Match the physical filesystem: a symlink can point out of the gofer mount.
    const physicalRoot = realpathSync(dataRoot)
    const type = statfsSync(physicalRoot).type
    if (platform === 'linux' && type === V9FS_MAGIC) {
      return isGvisorGofer9pMount(physicalRoot, readFileSync('/proc/self/mountinfo', 'utf8'))
    }
    return filesystemTypeIsLocalDisk(platform, type, () => statfsSync('/').type)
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
    return LINUX_LOCAL_FILESYSTEM_MAGICS.has(type)
  }
  // macOS assigns type numbers per loaded driver; match the local boot volume’s type.
  return platform === 'darwin' && type === rootType()
}
