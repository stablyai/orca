// Racy-safe stat fingerprint validation and bounded in-process caches for skill trees and SKILL.md admission.
import type { BigIntStats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { admittedSkill, type ScannedSkill } from './bot-skill-projects'
import {
  digestSkillTree,
  fingerprintSkillTree,
  normalizeSkillEntryKey,
  sameSkillPath,
  type SkillCopyLimits,
  type TreeStatFingerprint
} from './bot-skill-copy-tree'

// 2 s margin covers coarse timestamp volumes (FAT/SMB/1 s clocks) so same-tick edits never slip past.
export const RACY_STAT_WINDOW_MS = 2_000
const MAX_VERIFIED_STAT_CACHE = 512

export type RecordedSkillTreeStat = TreeStatFingerprint & {
  verifiedAtMs: number
}

type CachedVerifiedTree = RecordedSkillTreeStat & { digest: string }

const verifiedTreeCache = new Map<string, CachedVerifiedTree>()

function cacheKey(dir: string, allowSkippedLinks: boolean, platform: NodeJS.Platform): string {
  return `${allowSkippedLinks ? '1' : '0'}:${normalizeSkillEntryKey(dir, platform)}`
}

export function isSettledStat(
  stat: Pick<TreeStatFingerprint, 'maxTimestampMs'>,
  verifiedAtMs: number,
  nowMs = Date.now()
): boolean {
  return (
    verifiedAtMs - stat.maxTimestampMs >= RACY_STAT_WINDOW_MS &&
    nowMs - stat.maxTimestampMs >= RACY_STAT_WINDOW_MS
  )
}

export function matchesTrustedStat(
  live: TreeStatFingerprint,
  recorded: RecordedSkillTreeStat | undefined,
  nowMs = Date.now()
): boolean {
  return (
    recorded !== undefined &&
    live.fingerprint === recorded.fingerprint &&
    live.fileCount === recorded.fileCount &&
    live.totalBytes === recorded.totalBytes &&
    live.maxTimestampMs === recorded.maxTimestampMs &&
    isSettledStat(live, recorded.verifiedAtMs, nowMs)
  )
}

export function shouldPersistStatUpdate(
  existing: RecordedSkillTreeStat | undefined,
  next: RecordedSkillTreeStat
): boolean {
  if (!isSettledStat(next, next.verifiedAtMs, next.verifiedAtMs)) {
    return false
  }
  return (
    existing === undefined ||
    existing.fingerprint !== next.fingerprint ||
    existing.fileCount !== next.fileCount ||
    existing.totalBytes !== next.totalBytes ||
    existing.maxTimestampMs !== next.maxTimestampMs ||
    !isSettledStat(existing, existing.verifiedAtMs, existing.verifiedAtMs)
  )
}

function lookupCachedDigest(
  key: string,
  live: TreeStatFingerprint,
  nowMs: number
): CachedVerifiedTree | null {
  const cached = verifiedTreeCache.get(key)
  if (!cached || !matchesTrustedStat(live, cached, nowMs)) {
    return null
  }
  // Refresh LRU recency.
  verifiedTreeCache.delete(key)
  verifiedTreeCache.set(key, cached)
  return cached
}

export function rememberVerifiedTree(
  dir: string,
  allowSkippedLinks: boolean,
  stat: TreeStatFingerprint,
  digest: string,
  platform: NodeJS.Platform,
  verifiedAtMs: number
): void {
  if (!isSettledStat(stat, verifiedAtMs, verifiedAtMs)) {
    return
  }
  const key = cacheKey(dir, allowSkippedLinks, platform)
  verifiedTreeCache.delete(key)
  verifiedTreeCache.set(key, { ...stat, verifiedAtMs, digest })
  if (verifiedTreeCache.size > MAX_VERIFIED_STAT_CACHE) {
    const oldest = verifiedTreeCache.keys().next().value
    if (oldest !== undefined) {
      verifiedTreeCache.delete(oldest)
    }
  }
}

export function invalidateVerifiedTreeCache(dir: string, platform: NodeJS.Platform): void {
  verifiedTreeCache.delete(cacheKey(dir, false, platform))
  verifiedTreeCache.delete(cacheKey(dir, true, platform))
}

type CachedFileValue<T> = SettledFileStat & { verifiedAtMs: number; value: T }

/** Bounded LRU cache keyed by file path and settled `BigIntStats` signature. */
export function createSettledFileCache<T>(maxEntries = MAX_VERIFIED_STAT_CACHE) {
  const entries = new Map<string, CachedFileValue<T>>()
  return {
    get(path: string, sig: SettledFileStat, nowMs = Date.now()): T | undefined {
      const cached = entries.get(path)
      if (
        !cached ||
        !sameFileStatSignature(cached, sig) ||
        !isSettledStat(cached, cached.verifiedAtMs, nowMs)
      ) {
        return undefined
      }
      entries.delete(path)
      entries.set(path, cached)
      return cached.value
    },
    set(path: string, sig: SettledFileStat, verifiedAtMs: number, value: T): void {
      if (!isSettledStat(sig, verifiedAtMs, verifiedAtMs)) {
        entries.delete(path)
        return
      }
      entries.delete(path)
      entries.set(path, { ...sig, verifiedAtMs, value })
      if (entries.size > maxEntries) {
        const oldest = entries.keys().next().value
        if (oldest !== undefined) {
          entries.delete(oldest)
        }
      }
    },
    async readAfterStat(
      path: string,
      before: BigIntStats,
      load: () => Promise<T | null>
    ): Promise<T | null> {
      const beforeSig = fileStatSignature(before)
      const cached = this.get(path, beforeSig)
      if (cached !== undefined) {
        return cached
      }
      const readStartedAtMs = Date.now()
      const value = await load()
      if (value === null) {
        entries.delete(path)
        return null
      }
      const after = await lstat(path, { bigint: true }).catch(() => null)
      if (after?.isFile() && sameFileStatSignature(beforeSig, fileStatSignature(after))) {
        this.set(path, beforeSig, readStartedAtMs, value)
      } else {
        entries.delete(path)
      }
      return value
    },
    delete(path: string): void {
      entries.delete(path)
    }
  }
}

export type SettledFileStat = {
  dev: bigint
  ino: bigint
  mode: bigint
  size: bigint
  mtimeNs: bigint
  ctimeNs: bigint
  maxTimestampMs: number
}

export function fileStatSignature(stat: BigIntStats): SettledFileStat {
  const maxNs = stat.mtimeNs >= stat.ctimeNs ? stat.mtimeNs : stat.ctimeNs
  const { dev, ino, mode, size, mtimeNs, ctimeNs } = stat
  return {
    dev,
    ino,
    mode,
    size,
    mtimeNs,
    ctimeNs,
    maxTimestampMs: maxNs === 0n ? 0 : Number((maxNs + 999_999n) / 1_000_000n)
  }
}

export function sameFileStatSignature(a: SettledFileStat, b: SettledFileStat): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mode === b.mode &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.maxTimestampMs === b.maxTimestampMs
  )
}

const admittedSkillCache = createSettledFileCache<ScannedSkill>()

/** Admits a `SKILL.md` under a real folder, reusing a settled stat-verified result to skip
 *  re-reading and re-parsing unchanged skill files on repeated launches and turns. */
export async function readAdmittedOwnSkillFast(
  skillFile: string,
  expectedFolder: string,
  platform: NodeJS.Platform = process.platform
): Promise<ScannedSkill | null> {
  const before = await lstat(skillFile, { bigint: true }).catch(() => null)
  if (!before?.isFile()) {
    admittedSkillCache.delete(skillFile)
    return null
  }
  return admittedSkillCache.readAfterStat(skillFile, before, async () => {
    const skill = await admittedSkill(skillFile)
    return skill && sameSkillPath(skill.folder, expectedFolder, platform)
      ? Object.freeze(skill)
      : null
  })
}

/** Verifies a skill tree digest using a metadata-only fast path only when an eligible settled
 *  fingerprint exists; on cold misses goes straight to a single digest walk (no double lstat). */
export async function readSkillTreeDigestFast(args: {
  dir: string
  allowSkippedLinks: boolean
  expectedDigest?: string
  recordedStat?: RecordedSkillTreeStat
  platform: NodeJS.Platform
  signal?: AbortSignal
  limits?: SkillCopyLimits
}): Promise<
  | { status: 'ok'; digest: string; stat: RecordedSkillTreeStat; fromCache: boolean }
  | { status: 'invalid' }
  | { status: 'limit' }
  | { status: 'unreadable' }
> {
  const { dir, allowSkippedLinks, expectedDigest, recordedStat, platform, signal, limits } = args
  const nowMs = Date.now()
  const key = cacheKey(dir, allowSkippedLinks, platform)
  const hasTrustedManifest =
    expectedDigest !== undefined &&
    recordedStat !== undefined &&
    isSettledStat(recordedStat, recordedStat.verifiedAtMs, nowMs)
  const cachedEntry = verifiedTreeCache.get(key)
  const hasTrustedCache =
    cachedEntry !== undefined && isSettledStat(cachedEntry, cachedEntry.verifiedAtMs, nowMs)

  if (hasTrustedManifest || hasTrustedCache) {
    const live = await fingerprintSkillTree(dir, { allowSkippedLinks, signal, limits })
    if (live.status !== 'ok') {
      return { status: live.status }
    }
    if (hasTrustedManifest && matchesTrustedStat(live.stat, recordedStat, nowMs)) {
      return { status: 'ok', digest: expectedDigest!, stat: recordedStat!, fromCache: true }
    }
    const cached = lookupCachedDigest(key, live.stat, nowMs)
    if (cached !== null) {
      return {
        status: 'ok',
        digest: cached.digest,
        stat: {
          fingerprint: cached.fingerprint,
          fileCount: cached.fileCount,
          totalBytes: cached.totalBytes,
          maxTimestampMs: cached.maxTimestampMs,
          verifiedAtMs: cached.verifiedAtMs
        },
        fromCache: true
      }
    }
  }

  // Capture start time before reading so a slow walk can never mark an early file as settled.
  const walkStartedAtMs = Date.now()
  const full = await digestSkillTree(dir, { allowSkippedLinks, signal, limits })
  if (full.status !== 'ok') {
    return { status: full.status }
  }
  rememberVerifiedTree(dir, allowSkippedLinks, full.stat, full.digest, platform, walkStartedAtMs)
  return {
    status: 'ok',
    digest: full.digest,
    stat: { ...full.stat, verifiedAtMs: walkStartedAtMs },
    fromCache: false
  }
}
