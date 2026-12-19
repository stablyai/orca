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

type MountRecord = {
  id: number
  parentId: number
  order: number
  mountPoint: string
  isGofer: boolean
}

function isPathPrefix(prefix: string, path: string): boolean {
  return prefix === '/' || path === prefix || path.startsWith(`${prefix}/`)
}

function parseMountInfo(mountInfo: string): MountRecord[] {
  const records: MountRecord[] = []
  for (const [order, line] of mountInfo.split('\n').entries()) {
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
    const id = Number(mountFields[0])
    const parentId = Number(mountFields[1])
    if (!Number.isInteger(id) || !Number.isInteger(parentId)) {
      continue
    }
    const mountPoint = decodeMountInfoPath(mountPointField)
    const [fstype, source, superOptions = ''] = fsFields
    records.push({
      id,
      parentId,
      order,
      mountPoint: mountPoint === '/' ? '/' : mountPoint.replace(/\/+$/u, '') || '/',
      isGofer: fstype === '9p' && source === 'none' && superOptions.split(',').includes('trans=fd')
    })
  }
  return records
}

/** gVisor's runsc home is a gofer 9p mount (`9p none ... trans=fd`), backed by the sandboxed local fs. */
export function isGvisorGofer9pMount(dataRoot: string, mountInfo: string): boolean {
  const target = resolve(dataRoot)
  const records = parseMountInfo(mountInfo)
  const byId = new Map<number, MountRecord>()
  for (const record of records) {
    if (byId.has(record.id)) {
      // Duplicate mount IDs make visibility ambiguous; fail closed.
      return false
    }
    byId.set(record.id, record)
  }
  const ancestors = new Map<MountRecord, Set<number> | null>()
  const ancestorIds = (record: MountRecord): Set<number> | null => {
    const cached = ancestors.get(record)
    if (cached !== undefined) {
      return cached
    }
    const ids = new Set<number>()
    const chain = new Set<number>([record.id])
    let parentId = record.parentId
    while (parentId !== record.id) {
      const parent = byId.get(parentId)
      if (!parent) {
        break
      }
      if (chain.has(parent.id)) {
        ancestors.set(record, null)
        return null
      }
      chain.add(parent.id)
      ids.add(parent.id)
      parentId = parent.parentId
    }
    ancestors.set(record, ids)
    return ids
  }
  const isAncestorOrSelf = (maybeAncestor: MountRecord, record: MountRecord): boolean => {
    if (maybeAncestor.id === record.id) {
      return true
    }
    const ids = ancestorIds(record)
    return ids !== null && ids.has(maybeAncestor.id)
  }
  const overmirrors = (base: MountRecord): boolean => {
    for (const other of records) {
      if (other.id === base.id || other.order <= base.order) {
        continue
      }
      if (!isPathPrefix(other.mountPoint, base.mountPoint)) {
        continue
      }
      if (isAncestorOrSelf(other, base)) {
        continue
      }
      return true
    }
    return false
  }
  const isHidden = (record: MountRecord): boolean => {
    // A same-path descendant is stacked directly above its ancestor regardless of mount ID order.
    for (const other of records) {
      if (other.id === record.id || other.mountPoint !== record.mountPoint) {
        continue
      }
      if (isAncestorOrSelf(record, other)) {
        return true
      }
    }
    for (const other of records) {
      if (other.id === record.id || other.order <= record.order) {
        continue
      }
      if (!isPathPrefix(other.mountPoint, record.mountPoint)) {
        continue
      }
      if (isAncestorOrSelf(other, record)) {
        continue
      }
      return true
    }
    const ids = ancestorIds(record)
    if (ids === null) {
      return true
    }
    for (const ancestorId of ids) {
      const ancestor = byId.get(ancestorId)
      if (!ancestor || !overmirrors(ancestor)) {
        continue
      }
      for (const other of records) {
        if (other.id === ancestor.id || other.order <= ancestor.order) {
          continue
        }
        if (!isPathPrefix(other.mountPoint, ancestor.mountPoint)) {
          continue
        }
        if (isAncestorOrSelf(other, ancestor)) {
          continue
        }
        if (isAncestorOrSelf(other, record)) {
          continue
        }
        return true
      }
    }
    return false
  }
  let best: MountRecord | undefined
  for (const record of records) {
    if (!isPathPrefix(record.mountPoint, target) || isHidden(record)) {
      continue
    }
    if (
      best === undefined ||
      record.mountPoint.length > best.mountPoint.length ||
      (record.mountPoint.length === best.mountPoint.length && record.order > best.order)
    ) {
      best = record
    }
  }
  return best?.isGofer ?? false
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
