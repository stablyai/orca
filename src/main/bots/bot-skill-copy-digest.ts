// The bounded, symlink-safe walk that fingerprints or SHA-256 digests a bot skill copy's tree.
import { createHash, type Hash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'

import {
  finalizeTreeStat,
  readSortedDirectoryNames,
  recordFileStat,
  SKILL_COPY_IO_CHUNK_BYTES,
  SKILL_COPY_LIMITS,
  type SkillCopyLimits,
  type TreeStatFingerprint,
  type TreeWalkFailure,
  type WalkCounters
} from './bot-skill-copy-tree'

export type FingerprintTreeResult = { status: 'ok'; stat: TreeStatFingerprint } | TreeWalkFailure
export type DigestTreeResult =
  | { status: 'ok'; digest: string; stat: TreeStatFingerprint }
  | TreeWalkFailure

function exceedsFileLimits(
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

async function hashFileBounded(
  contentHash: Hash,
  filePath: string,
  relPath: string,
  entryStat: BigIntStats,
  buffer: Buffer,
  maxFileBytes: number,
  remainingTotalBytes: number,
  signal?: AbortSignal
): Promise<{ status: 'ok'; stat: BigIntStats; bytesRead: number } | TreeWalkFailure> {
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
          const hashed = await hashFileBounded(
            contentHash,
            fullPath,
            relPath,
            entryStat,
            buffer,
            limits.maximumSingleFileBytes,
            limits.maximumTotalBytes - counters.totalBytes,
            options.signal
          )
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
