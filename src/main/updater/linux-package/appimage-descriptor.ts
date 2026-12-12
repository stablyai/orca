import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  type BigIntStats,
  type Stats
} from 'node:fs'
import { isAbsolute } from 'node:path'
import { appImageCacheKeyFromStats } from '../../../shared/desktop-distribution/appimage/appimage-cache-identity'

const APPIMAGE_HEADER_LENGTH = 11
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46])
const APPIMAGE_TYPE2_MAGIC = Buffer.from([0x41, 0x49, 0x02])

export type AppImageDescriptorSnapshot = {
  readonly dev: bigint
  readonly ino: bigint
  readonly size: bigint
  readonly mtimeNs: bigint
  readonly ctimeNs: bigint
  readonly mode: bigint
  readonly nlink: bigint
}

export type AppImageDescriptor = {
  readonly appImagePath: string
  readonly fd: number
  readonly cacheKey: string
  readonly snapshot: AppImageDescriptorSnapshot
  readonly isClosed: () => boolean
  readonly matchesCurrentStats: () => boolean
  readonly close: () => void
}

export type OpenAppImageDescriptorOptions = {
  requireAppImageHeader?: boolean
}

const openDescriptorClosers = new Set<() => void>()

function closeAllOpenDescriptors(): void {
  for (const close of openDescriptorClosers) {
    close()
  }
}

function registerDescriptorCloser(close: () => void): void {
  if (openDescriptorClosers.size === 0) {
    process.on('exit', closeAllOpenDescriptors)
  }
  openDescriptorClosers.add(close)
}

function unregisterDescriptorCloser(close: () => void): void {
  openDescriptorClosers.delete(close)
  if (openDescriptorClosers.size === 0) {
    process.off('exit', closeAllOpenDescriptors)
  }
}

function isAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0') && isAbsolute(value)
}

export function readExactAt(fd: number, length: number): Buffer | null {
  const bytes = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const count = readSync(fd, bytes, offset, length - offset, offset)
    if (count === 0) {
      return null
    }
    offset += count
  }
  return bytes
}

function hasValidAppImageHeader(fd: number): boolean {
  const header = readExactAt(fd, APPIMAGE_HEADER_LENGTH)
  return (
    header !== null &&
    header.subarray(0, 4).equals(ELF_MAGIC) &&
    header.subarray(8, 11).equals(APPIMAGE_TYPE2_MAGIC)
  )
}

function snapshotFromBigIntStats(stats: BigIntStats): AppImageDescriptorSnapshot {
  return {
    dev: stats.dev,
    ino: stats.ino,
    size: stats.size,
    mtimeNs: stats.mtimeNs,
    ctimeNs: stats.ctimeNs,
    mode: stats.mode,
    nlink: stats.nlink
  }
}

function matchesSnapshot(expected: AppImageDescriptorSnapshot, current: BigIntStats): boolean {
  return (
    current.isFile() &&
    (current.mode & 0o111n) !== 0n &&
    current.nlink > 0n &&
    current.dev === expected.dev &&
    current.ino === expected.ino &&
    current.size === expected.size &&
    current.mtimeNs === expected.mtimeNs &&
    current.ctimeNs === expected.ctimeNs &&
    current.mode === expected.mode &&
    current.nlink === expected.nlink
  )
}

function closeFdQuietly(fd: number): void {
  try {
    closeSync(fd)
  } catch {
    // Advisory cleanup must not mask validation or extraction results.
  }
}

function openNoFollowReadOnly(filePath: string): number {
  return openSync(filePath, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
}

function readStats(fd: number): Stats {
  return fstatSync(fd)
}

function readBigIntStats(fd: number): BigIntStats {
  return fstatSync(fd, { bigint: true })
}

export function inspectRegularFileNoFollow<T>(
  filePath: string,
  inspect: (fd: number, stats: Stats) => T
): T | null {
  let fd: number | undefined
  try {
    fd = openNoFollowReadOnly(filePath)
    const stats = readStats(fd)
    return stats.isFile() ? inspect(fd, stats) : null
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      closeFdQuietly(fd)
    }
  }
}

/** Open an AppImage with O_NOFOLLOW and retain its descriptor and fstat identity until closed. */
export function openAppImageDescriptor(
  appImagePath: string,
  options: OpenAppImageDescriptorOptions = {}
): AppImageDescriptor | null {
  if (!isAbsolutePath(appImagePath)) {
    return null
  }

  let fd: number | undefined
  try {
    fd = openNoFollowReadOnly(appImagePath)
    const beforeStats = readBigIntStats(fd)
    const stats = readStats(fd)
    const afterStats = readBigIntStats(fd)
    const snapshot = snapshotFromBigIntStats(beforeStats)
    if (!matchesSnapshot(snapshot, afterStats)) {
      closeFdQuietly(fd)
      return null
    }
    if (options.requireAppImageHeader && !hasValidAppImageHeader(fd)) {
      closeFdQuietly(fd)
      return null
    }

    const retainedFd = fd
    const cacheKey = appImageCacheKeyFromStats(stats)
    let closed = false

    const close = (): void => {
      if (closed) {
        return
      }
      closed = true
      unregisterDescriptorCloser(close)
      closeFdQuietly(retainedFd)
    }

    registerDescriptorCloser(close)

    return {
      appImagePath,
      fd: retainedFd,
      cacheKey,
      snapshot,
      isClosed: () => closed,
      matchesCurrentStats: () => {
        if (closed) {
          return false
        }
        try {
          return matchesSnapshot(snapshot, readBigIntStats(retainedFd))
        } catch {
          return false
        }
      },
      close
    }
  } catch {
    if (fd !== undefined) {
      closeFdQuietly(fd)
    }
    return null
  }
}
