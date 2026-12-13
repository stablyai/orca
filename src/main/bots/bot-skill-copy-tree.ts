// Bounded, symlink-safe tree stat fingerprinting and SHA-256 digesting for bot skill copies.
import type { Hash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { sep } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { openDirectory } from '../../shared/open-directory'
import { SKILL_PACKAGE_OBSERVATION_LIMITS } from '../skills/package-archive/skill-package-identity'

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

export type TreeWalkFailure = { status: 'invalid' } | { status: 'limit' } | { status: 'unreadable' }
export type WalkCounters = { entryCount: number; fileCount: number; totalBytes: number }

export function compareCodeUnits(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1
}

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
