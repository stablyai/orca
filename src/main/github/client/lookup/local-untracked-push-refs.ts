import { realpath } from 'node:fs'
import { lstat, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  createExactPackedRefsLookup,
  decodeTrimmedUtf8Buffer,
  emptyPackedRefsLookup,
  isSafeRefName,
  type PackedRefsLookup
} from '../../../git/refs/resolution/packed-refs-parser'
import { runCoalescedProbe, type CoalescedProbes } from '../../../git/remotes/coalesced-probe'
import {
  findEnclosingGitDir,
  hasRelocatingGitEnv
} from '../../../git/source-control/resolve-git-dir'
import { normalizeConfigPathKey } from '../../repositories/local-git-config-signature-files'
import { getTrackedUpstreamRoute } from './tracked-upstream-cache'
import type { TrackedUpstreamLocalGitOptions } from './tracked-upstream-probe'

const realpathNative = promisify(realpath.native)
const OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const WIN32_RESERVED_SEGMENT = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const CASE_SENSITIVE_LOOSE_REF_CHECK = process.platform === 'darwin' || process.platform === 'win32'
const LOOSE_REF_READ_CONCURRENCY = 8
const MAX_LOOSE_REF_BYTES = 4096
const MAX_UNSORTED_BYTES = 256 * 1024
const MAX_PACKED_BYTES = 16n * 1024n * 1024n
const MAX_PACKED_TOTAL = 32n * 1024n * 1024n
const MAX_PACKED_ENTRIES = 4
const IDLE_EVICT_MS = 60_000
const RACY_MARGIN_NS = 2_000_000_000n

const FALLBACK = Symbol('fallback')
type Fallback = typeof FALLBACK
type RefOidResult = string | null | Fallback
type PackedRefsStat = { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }
type PackedRefsCacheEntry = { key: string; size: bigint; lookup: PackedRefsLookup }

const packedRefsCache = new Map<string, PackedRefsCacheEntry>()
const inFlightPackedRefs: CoalescedProbes<PackedRefsLookup | Fallback> = new Map()
let packedRefsTotalBytes = 0n
let packedRefsIdleTimer: ReturnType<typeof setTimeout> | undefined

const statKey = (s: PackedRefsStat): string =>
  `${s.dev}\0${s.ino}\0${s.size}\0${s.mtimeNs}\0${s.ctimeNs}`

function isCacheableStat(s: PackedRefsStat, capturedAtMs: number): boolean {
  const capturedNs = BigInt(capturedAtMs) * 1_000_000n
  const newestNs = s.mtimeNs > s.ctimeNs ? s.mtimeNs : s.ctimeNs
  return s.ino !== 0n && newestNs <= capturedNs && capturedNs - newestNs >= RACY_MARGIN_NS
}

function resetIdleTimer(): void {
  clearTimeout(packedRefsIdleTimer)
  packedRefsIdleTimer = undefined
  if (packedRefsCache.size === 0) {
    return
  }
  packedRefsIdleTimer = setTimeout(() => {
    packedRefsCache.clear()
    packedRefsTotalBytes = 0n
    packedRefsIdleTimer = undefined
  }, IDLE_EVICT_MS)
  packedRefsIdleTimer.unref?.()
}

function evictPackedRefs(cacheKey: string): void {
  const existing = packedRefsCache.get(cacheKey)
  if (!existing) {
    return
  }
  packedRefsCache.delete(cacheKey)
  packedRefsTotalBytes =
    packedRefsTotalBytes > existing.size ? packedRefsTotalBytes - existing.size : 0n
  if (packedRefsCache.size === 0) {
    resetIdleTimer()
  }
}

function cachePackedRefs(cacheKey: string, entry: PackedRefsCacheEntry): void {
  evictPackedRefs(cacheKey)
  packedRefsCache.set(cacheKey, entry)
  packedRefsTotalBytes += entry.size
  while (packedRefsCache.size > MAX_PACKED_ENTRIES || packedRefsTotalBytes > MAX_PACKED_TOTAL) {
    const oldestKey = packedRefsCache.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    evictPackedRefs(oldestKey)
  }
  resetIdleTimer()
}

function isSafeExactRef(ref: string): boolean {
  if (!isSafeRefName(ref)) {
    return false
  }
  for (let i = 0; i < ref.length; i += 1) {
    const code = ref.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      return false
    }
  }
  for (const part of ref.split('/')) {
    if (part === '.' || (process.platform === 'win32' && WIN32_RESERVED_SEGMENT.test(part))) {
      return false
    }
  }
  return true
}

async function readLooseRefOid(realCommonDir: string, ref: string): Promise<RefOidResult> {
  const refPath = join(realCommonDir, ...ref.split('/'))
  try {
    const stats = await lstat(refPath)
    if (stats.isDirectory()) {
      return null
    }
    if (!stats.isFile() || stats.size > MAX_LOOSE_REF_BYTES) {
      return FALLBACK
    }
    const buf = await readFile(refPath)
    if (CASE_SENSITIVE_LOOSE_REF_CHECK) {
      const physicalPath = await realpathNative(refPath)
      if (physicalPath !== refPath) {
        return physicalPath.toLowerCase() === refPath.toLowerCase() ? null : FALLBACK
      }
    }
    const content = decodeTrimmedUtf8Buffer(buf)
    return OBJECT_ID_PATTERN.test(content) ? content : FALLBACK
  } catch (error) {
    return isDefinitiveAbsence(error) ? null : FALLBACK
  }
}

async function readLooseRefsInto(
  realCommonDir: string,
  refs: readonly string[],
  tips: Map<string, string>,
  absent: string[]
): Promise<boolean> {
  const reads = await mapWithConcurrency(
    refs,
    LOOSE_REF_READ_CONCURRENCY,
    async (ref): Promise<{ ref: string; oid: RefOidResult }> => ({
      ref,
      oid: await readLooseRefOid(realCommonDir, ref)
    })
  )
  for (const { ref, oid } of reads) {
    if (oid === FALLBACK) {
      return false
    }
    if (oid !== null) {
      tips.set(ref, oid)
    } else {
      absent.push(ref)
    }
  }
  return true
}

async function statPackedRefs(path: string): Promise<PackedRefsStat | null | Fallback> {
  try {
    const stats = await stat(path, { bigint: true })
    return stats.isFile() && stats.size <= MAX_PACKED_BYTES ? stats : FALLBACK
  } catch (error) {
    return isDefinitiveAbsence(error) ? null : FALLBACK
  }
}

async function readPackedRefsLookup(realCommonDir: string): Promise<PackedRefsLookup | Fallback> {
  const cacheKey = normalizeConfigPathKey(realCommonDir)
  const packedRefsPath = join(realCommonDir, 'packed-refs')
  const miss = (absent: boolean): PackedRefsLookup | Fallback => {
    evictPackedRefs(cacheKey)
    return absent ? emptyPackedRefsLookup() : FALLBACK
  }
  const capturedAtMs = Date.now()
  const before = await statPackedRefs(packedRefsPath)
  if (before === null || before === FALLBACK) {
    return miss(before === null)
  }
  const beforeKey = statKey(before)
  const cacheable = isCacheableStat(before, capturedAtMs)
  const loadVerified = async (canCache: () => boolean): Promise<PackedRefsLookup | Fallback> => {
    try {
      const buf = await readFile(packedRefsPath)
      const after = await statPackedRefs(packedRefsPath)
      if (after === null || after === FALLBACK) {
        return miss(after === null)
      }
      const lookup =
        statKey(after) === beforeKey && BigInt(buf.length) === after.size
          ? createExactPackedRefsLookup(buf, MAX_UNSORTED_BYTES)
          : null
      if (!lookup) {
        return FALLBACK
      }
      if (canCache()) {
        cachePackedRefs(cacheKey, { key: beforeKey, size: after.size, lookup })
      }
      return lookup
    } catch (error) {
      return miss(isDefinitiveAbsence(error))
    }
  }
  if (!cacheable) {
    evictPackedRefs(cacheKey)
    return loadVerified(() => false)
  }
  const cached = packedRefsCache.get(cacheKey)
  if (cached && cached.key === beforeKey) {
    packedRefsCache.delete(cacheKey)
    packedRefsCache.set(cacheKey, cached)
    resetIdleTimer()
    return cached.lookup
  }
  return runCoalescedProbe(inFlightPackedRefs, `${cacheKey}\0${beforeKey}`, loadVerified)
}

async function fillFromPacked(
  realCommonDir: string,
  refs: readonly string[],
  tips: Map<string, string>
): Promise<boolean> {
  const lookup = await readPackedRefsLookup(realCommonDir)
  if (lookup === FALLBACK) {
    return false
  }
  for (const ref of refs) {
    const oid = lookup.get(ref)
    if (oid !== undefined) {
      if (!OBJECT_ID_PATTERN.test(oid)) {
        return false
      }
      tips.set(ref, oid)
    }
  }
  return true
}

/** Resolve exact branch and remote-tracking OIDs from the Git files backend; null falls back. */
export async function readLocalUntrackedPushRefTips(
  repoPath: string,
  branchName: string,
  remoteNames: readonly string[],
  connectionId?: string | null,
  localGitOptions: TrackedUpstreamLocalGitOptions = {}
): Promise<Map<string, string> | null> {
  if (
    connectionId ||
    hasRelocatingGitEnv() ||
    !getTrackedUpstreamRoute(repoPath, connectionId, localGitOptions).signed
  ) {
    return null
  }
  const localRef = `refs/heads/${branchName}`
  const uniqueRemotes = [...new Set(remoteNames)]
  const remoteRef = (name: string): string => `refs/remotes/${name}/${branchName}`
  if (!isSafeExactRef(localRef) || uniqueRemotes.some((r) => !isSafeExactRef(remoteRef(r)))) {
    return null
  }
  const located = await findEnclosingGitDir(repoPath, {})
  const realCommonDir = located ? await realpathNative(located.commonDir).catch(() => null) : null
  // Reftable repos store refs outside loose files and packed-refs; let Git read them.
  const dir = realCommonDir
    ? await stat(join(realCommonDir, 'reftable')).then(
        () => null,
        (error) => (isDefinitiveAbsence(error) ? realCommonDir : null)
      )
    : null
  if (!dir) {
    return null
  }

  const originRef = uniqueRemotes.includes('origin') ? remoteRef('origin') : null
  const phase1Refs = originRef ? [localRef, originRef] : [localRef]
  const tips = new Map<string, string>()
  const phase1Absent: string[] = []
  if (
    !(await readLooseRefsInto(dir, phase1Refs, tips, phase1Absent)) ||
    (phase1Absent.length > 0 && !(await fillFromPacked(dir, phase1Absent, tips)))
  ) {
    return null
  }
  if ((originRef && tips.has(originRef)) || !tips.has(localRef)) {
    return tips
  }

  const looseRemoteDirs = await readdir(join(dir, 'refs', 'remotes')).then(
    (entries) => new Set(entries.map((entry) => entry.normalize('NFC'))),
    (error) => (isDefinitiveAbsence(error) ? new Set<string>() : null)
  )
  if (!looseRemoteDirs) {
    return null
  }

  const looseCandidates: string[] = []
  const pendingPackedRefs: string[] = []
  for (const remoteName of uniqueRemotes) {
    if (remoteName !== 'origin') {
      const topDir = (remoteName.split('/')[0] ?? '').normalize('NFC')
      const target = looseRemoteDirs.has(topDir) ? looseCandidates : pendingPackedRefs
      target.push(remoteRef(remoteName))
    }
  }
  if (
    (looseCandidates.length > 0 &&
      !(await readLooseRefsInto(dir, looseCandidates, tips, pendingPackedRefs))) ||
    (pendingPackedRefs.length > 0 && !(await fillFromPacked(dir, pendingPackedRefs, tips)))
  ) {
    return null
  }
  return tips
}
