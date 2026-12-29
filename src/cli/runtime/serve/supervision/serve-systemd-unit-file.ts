import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { RuntimeClientError } from '../../connection/types'

const MAX_SYSTEMD_UNIT_BYTES = 64 * 1024
const EXCLUSIVE_WRITE_FLAGS =
  fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0)

export type ExistingSystemdUnit =
  | { kind: 'absent' }
  | { kind: 'directory' }
  | { kind: 'nonregular' }
  | { kind: 'too-large'; mode: number }
  | { kind: 'regular'; content: string; stat: BigIntStats }

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

function classifyNonRegular(stat: BigIntStats): ExistingSystemdUnit | null {
  return stat.isDirectory() ? { kind: 'directory' } : !stat.isFile() ? { kind: 'nonregular' } : null
}

/** Reads an existing systemd unit path without following symlinks, blocking on FIFOs, or reading unbounded files. */
export function readExistingSystemdUnit(unitPath: string): ExistingSystemdUnit {
  let entry: BigIntStats
  try {
    entry = lstatSync(unitPath, { bigint: true })
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return { kind: 'absent' }
    }
    throw error
  }
  const nonRegular = classifyNonRegular(entry)
  if (nonRegular) {
    return nonRegular
  }
  let fd: number
  try {
    fd = openSync(
      unitPath,
      fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)
    )
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') {
      return { kind: 'absent' }
    }
    if (code === 'ELOOP') {
      return { kind: 'nonregular' }
    }
    throw error
  }
  try {
    const stat = fstatSync(fd, { bigint: true })
    const fdNonRegular = classifyNonRegular(stat)
    if (fdNonRegular) {
      return fdNonRegular
    }
    if (stat.size > BigInt(MAX_SYSTEMD_UNIT_BYTES)) {
      return { kind: 'too-large', mode: Number(stat.mode & 0o777n) }
    }
    const buf = Buffer.allocUnsafe(MAX_SYSTEMD_UNIT_BYTES + 1)
    let total = 0
    while (total < buf.length) {
      const read = readSync(fd, buf, total, buf.length - total, null)
      if (read === 0) {
        break
      }
      total += read
    }
    return total > MAX_SYSTEMD_UNIT_BYTES
      ? { kind: 'too-large', mode: Number(stat.mode & 0o777n) }
      : { kind: 'regular', content: buf.subarray(0, total).toString('utf8'), stat }
  } finally {
    closeSync(fd)
  }
}

function sameRegularUnit(
  before: Extract<ExistingSystemdUnit, { kind: 'regular' }>,
  after: ExistingSystemdUnit
): boolean {
  return (
    after.kind === 'regular' &&
    after.stat.dev === before.stat.dev &&
    after.stat.ino === before.stat.ino &&
    after.stat.mode === before.stat.mode &&
    after.stat.size === before.stat.size &&
    after.stat.mtimeNs === before.stat.mtimeNs &&
    after.stat.ctimeNs === before.stat.ctimeNs &&
    after.content === before.content
  )
}

function writeExclusiveFile(
  filePath: string,
  content: string,
  mode: number,
  exactMode: boolean
): void {
  const fd = openSync(filePath, EXCLUSIVE_WRITE_FLAGS, mode)
  try {
    writeFileSync(fd, content, 'utf8')
    if (exactMode) {
      fchmodSync(fd, mode)
    }
  } catch (error) {
    closeSync(fd)
    try {
      unlinkSync(filePath)
    } catch {}
    throw error
  }
  closeSync(fd)
}

/** Writes a systemd unit atomically in its directory without following symlinks or truncating hard links. */
export function writeSystemdUnitSafely(
  unitPath: string,
  content: string,
  existing: ExistingSystemdUnit,
  force: boolean
): void {
  const dir = dirname(unitPath)
  mkdirSync(dir, { recursive: true })
  const preserveMode = existing.kind === 'regular' || existing.kind === 'too-large'
  const mode =
    existing.kind === 'regular'
      ? Number(existing.stat.mode & 0o777n)
      : existing.kind === 'too-large'
        ? existing.mode
        : 0o644
  const tempPath = join(
    dir,
    `.${basename(unitPath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  )
  writeExclusiveFile(tempPath, content, mode, preserveMode)
  let cleanupTemp = true
  try {
    if (existing.kind === 'absent' && !force) {
      try {
        linkSync(tempPath, unitPath)
        return
      } catch (error) {
        const code = errorCode(error)
        if (code === 'EEXIST') {
          throw new RuntimeClientError(
            'service_unit_customized',
            `Refusing to overwrite ${unitPath} because it appeared during install.`
          )
        }
        if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV') {
          throw error
        }
        try {
          writeExclusiveFile(unitPath, content, 0o644, false)
          return
        } catch (openError) {
          if (errorCode(openError) === 'EEXIST') {
            throw new RuntimeClientError(
              'service_unit_customized',
              `Refusing to overwrite ${unitPath} because it appeared during install.`
            )
          }
          throw openError
        }
      }
    }
    if (
      !force &&
      existing.kind === 'regular' &&
      !sameRegularUnit(existing, readExistingSystemdUnit(unitPath))
    ) {
      throw new RuntimeClientError(
        'service_unit_customized',
        `Refusing to overwrite ${unitPath} because it changed during install.`
      )
    }
    // Atomic rename replaces only the unit entry itself, never following a symlink or truncating a hard link.
    renameSync(tempPath, unitPath)
    cleanupTemp = false
  } finally {
    if (cleanupTemp) {
      try {
        unlinkSync(tempPath)
      } catch {}
    }
  }
}
