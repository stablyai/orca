// Bounded, symlink-safe tree stat fingerprinting and SHA-256 digesting for bot skill copies.
import { createHash, type Hash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { openDirectory } from '#shared/open-directory'
import { SKILL_PACKAGE_OBSERVATION_LIMITS } from '../../skills/package-archive/skill-package-identity'
import { compareCodeUnits } from '#shared/text/compare-code-units'

export type SkillCopyLimits = {
  readonly maximumDepth: number
  readonly maximumEntries: number
  readonly maximumFiles: number
  readonly maximumSingleFileBytes: number
  readonly maximumTotalBytes: number
}

export const SKILL_COPY_LIMITS: SkillCopyLimits = SKILL_PACKAGE_OBSERVATION_LIMITS
export const MAX_SKILL_COPY_DEPTH = SKILL_COPY_LIMITS.maximumDepth
export const SKILL_COPY_IO_CHUNK_BYTES = 64 * 1024

export type TreeStatFingerprint = {
  fingerprint: string
  fileCount: number
  totalBytes: number
  maxTimestampMs: number
}

type TreeWalkFailure = { status: 'invalid' } | { status: 'limit' } | { status: 'unreadable' }
export type FingerprintTreeResult = { status: 'ok'; stat: TreeStatFingerprint } | TreeWalkFailure
export type DigestTreeResult =
  | { status: 'ok'; digest: string; stat: TreeStatFingerprint }
  | TreeWalkFailure

export type WalkCounters = { entryCount: number; fileCount: number; totalBytes: number }

export function normalizeSkillEntryKey(entry: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? entry.toLowerCase() : entry
}

export function sameSkillPath(
  left: string | null,
  right: string,
  platform: NodeJS.Platform
): boolean {
  return (
    left !== null &&
    (platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right)
  )
}

export function relativeWithinSkillFolder(
  parent: string,
  child: string,
  platform: NodeJS.Platform
): string | null {
  if (sameSkillPath(child, parent, platform)) {
    return ''
  }
  const prefix = parent.endsWith(sep) ? parent : `${parent}${sep}`
  const matches =
    platform === 'win32'
      ? child.toLowerCase().startsWith(prefix.toLowerCase())
      : child.startsWith(prefix)
  return matches ? child.slice(prefix.length) : null
}

/** Whether `stat` is still the real folder (not a link) seen before. */
export function isSameRealDir(
  stat: BigIntStats | null,
  seen: { dev: bigint; ino: bigint }
): stat is BigIntStats {
  return (
    stat !== null &&
    stat.isDirectory() &&
    !stat.isSymbolicLink() &&
    stat.dev === seen.dev &&
    stat.ino === seen.ino
  )
}

/** Checks `lstat`, distinguishing confirmed absence from unreadable permission/lock errors. */
export async function inspectPathState(
  path: string
): Promise<
  | { state: 'present'; stat: Awaited<ReturnType<typeof lstat>> }
  | { state: 'missing' }
  | { state: 'unreadable' }
> {
  try {
    return { state: 'present', stat: await lstat(path) }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { state: 'missing' } : { state: 'unreadable' }
  }
}

export function recordFileStat(
  hash: Hash,
  relPath: string,
  stat: BigIntStats,
  currentMaxNs: bigint
): bigint {
  hash.update(
    `F\0${relPath}\0${stat.dev}\0${stat.ino}\0${stat.mode}\0${stat.size}\0${stat.mtimeNs}\0${stat.ctimeNs}\0`
  )
  const fileMaxNs = stat.mtimeNs >= stat.ctimeNs ? stat.mtimeNs : stat.ctimeNs
  return fileMaxNs > currentMaxNs ? fileMaxNs : currentMaxNs
}

export function finalizeTreeStat(
  hash: Hash,
  counters: WalkCounters,
  maxTsNs: bigint
): TreeStatFingerprint {
  return {
    fingerprint: hash.digest('hex'),
    fileCount: counters.fileCount,
    totalBytes: counters.totalBytes,
    maxTimestampMs: maxTsNs === 0n ? 0 : Number((maxTsNs + 999_999n) / 1_000_000n)
  }
}

export async function readSortedDirectoryNames(
  dir: string,
  counters: WalkCounters,
  limits: SkillCopyLimits,
  signal?: AbortSignal
): Promise<{ status: 'ok'; names: string[] } | TreeWalkFailure> {
  let handle: Awaited<ReturnType<typeof openDirectory>>
  try {
    handle = await openDirectory(dir)
  } catch {
    return { status: 'unreadable' }
  }
  const names: string[] = []
  try {
    for (;;) {
      signal?.throwIfAborted()
      const entry = await handle.read()
      if (!entry) {
        break
      }
      counters.entryCount += 1
      if (counters.entryCount > limits.maximumEntries) {
        return { status: 'limit' }
      }
      names.push(entry.name)
    }
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return { status: 'unreadable' }
  } finally {
    await handle.close().catch(() => {})
  }
  names.sort(compareCodeUnits)
  return { status: 'ok', names }
}

/** Whether the file just counted goes over the limit for files, one file's size or the total size. */
export function exceedsFileLimits(
  entryStat: BigIntStats,
  counters: WalkCounters,
  limits: SkillCopyLimits
): boolean {
  return (
    counters.fileCount > limits.maximumFiles ||
    entryStat.size > BigInt(limits.maximumSingleFileBytes) ||
    counters.totalBytes + Number(entryStat.size) > limits.maximumTotalBytes
  )
}

type BoundedFileHash = {
  contentHash: Hash
  filePath: string
  relPath: string
  entryStat: BigIntStats
  buffer: Buffer
  maxFileBytes: number
  remainingTotalBytes: number
  signal?: AbortSignal
}

async function hashFileBounded({
  contentHash,
  filePath,
  relPath,
  entryStat,
  buffer,
  maxFileBytes,
  remainingTotalBytes,
  signal
}: BoundedFileHash): Promise<
  { status: 'ok'; stat: BigIntStats; bytesRead: number } | TreeWalkFailure
> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(filePath, 'r')
  } catch {
    return { status: 'unreadable' }
  }
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || opened.dev !== entryStat.dev || opened.ino !== entryStat.ino) {
      return { status: 'unreadable' }
    }
    if (opened.size > BigInt(maxFileBytes) || Number(opened.size) > remainingTotalBytes) {
      return { status: 'limit' }
    }
    const expectedSize = Number(opened.size)
    contentHash.update(`F\0${relPath}\0${expectedSize}\0`)
    let totalRead = 0
    for (;;) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) {
        break
      }
      totalRead += bytesRead
      if (totalRead > expectedSize) {
        return { status: 'unreadable' }
      }
      contentHash.update(buffer.subarray(0, bytesRead))
    }
    if (totalRead !== expectedSize) {
      return { status: 'unreadable' }
    }
    contentHash.update('\0')
    return { status: 'ok', stat: opened, bytesRead: totalRead }
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return { status: 'unreadable' }
  } finally {
    await handle.close().catch(() => {})
  }
}

async function walkSkillTree(
  root: string,
  options: {
    allowSkippedLinks: boolean
    signal?: AbortSignal
    limits?: SkillCopyLimits
    readContents: boolean
  }
): Promise<DigestTreeResult> {
  const limits = options.limits ?? SKILL_COPY_LIMITS
  const contentHash = options.readContents ? createHash('sha256') : null
  const buffer = options.readContents ? Buffer.allocUnsafe(SKILL_COPY_IO_CHUNK_BYTES) : null
  const statHash = createHash('sha256')
  const counters: WalkCounters = { entryCount: 0, fileCount: 0, totalBytes: 0 }
  let maxTsNs = 0n

  const walk = async (
    dir: string,
    relPrefix: string,
    depth: number
  ): Promise<'ok' | 'invalid' | 'limit' | 'unreadable'> => {
    options.signal?.throwIfAborted()
    if (depth > limits.maximumDepth) {
      return 'limit'
    }
    const listing = await readSortedDirectoryNames(dir, counters, limits, options.signal)
    if (listing.status !== 'ok') {
      return listing.status
    }
    for (const name of listing.names) {
      options.signal?.throwIfAborted()
      const fullPath = join(dir, name)
      const entryStat = await lstat(fullPath, { bigint: true }).catch(() => null)
      if (!entryStat) {
        return 'unreadable'
      }
      if (entryStat.isSymbolicLink()) {
        if (!options.allowSkippedLinks) {
          return 'invalid'
        }
        continue
      }
      const relPath = relPrefix ? `${relPrefix}/${name}` : name
      if (entryStat.isDirectory()) {
        contentHash?.update(`D\0${relPath}\0`)
        statHash.update(`D\0${relPath}\0`)
        const child = await walk(fullPath, relPath, depth + 1)
        if (child !== 'ok') {
          return child
        }
      } else if (entryStat.isFile()) {
        counters.fileCount += 1
        if (exceedsFileLimits(entryStat, counters, limits)) {
          return 'limit'
        }
        if (contentHash && buffer) {
          const hashed = await hashFileBounded({
            contentHash,
            filePath: fullPath,
            relPath,
            entryStat,
            buffer,
            maxFileBytes: limits.maximumSingleFileBytes,
            remainingTotalBytes: limits.maximumTotalBytes - counters.totalBytes,
            signal: options.signal
          })
          if (hashed.status !== 'ok') {
            return hashed.status
          }
          counters.totalBytes += hashed.bytesRead
          maxTsNs = recordFileStat(statHash, relPath, hashed.stat, maxTsNs)
        } else {
          counters.totalBytes += Number(entryStat.size)
          maxTsNs = recordFileStat(statHash, relPath, entryStat, maxTsNs)
        }
      } else if (!options.allowSkippedLinks) {
        return 'invalid'
      }
    }
    return 'ok'
  }

  const outcome = await walk(root, '', 0)
  return outcome === 'ok'
    ? {
        status: 'ok',
        digest: contentHash ? contentHash.digest('hex') : '',
        stat: finalizeTreeStat(statHash, counters, maxTsNs)
      }
    : { status: outcome }
}

export async function fingerprintSkillTree(
  root: string,
  options: { allowSkippedLinks: boolean; signal?: AbortSignal; limits?: SkillCopyLimits }
): Promise<FingerprintTreeResult> {
  const result = await walkSkillTree(root, { ...options, readContents: false })
  return result.status === 'ok' ? { status: 'ok', stat: result.stat } : result
}

export async function digestSkillTree(
  root: string,
  options: { allowSkippedLinks: boolean; signal?: AbortSignal; limits?: SkillCopyLimits }
): Promise<DigestTreeResult> {
  return walkSkillTree(root, { ...options, readContents: true })
}
