import { realpath } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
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
import {
  findEnclosingGitDir,
  hasRelocatingGitEnv
} from '../../../git/source-control/resolve-git-dir'
import { normalizeConfigPathKey } from '../../repositories/local-git-config-signature-files'
import { getTrackedUpstreamRoute } from './tracked-upstream-cache'
import type { TrackedUpstreamLocalGitOptions } from './tracked-upstream-probe'

const realpathNative = promisify(realpath.native)
const OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const CASE_SENSITIVE_LOOSE_REF_CHECK = process.platform === 'darwin' || process.platform === 'win32'
const LOOSE_REF_READ_CONCURRENCY = 8
const MAX_CACHED_PACKED_REFS_BYTES = 16 * 1024 * 1024
const MAX_CACHED_PACKED_REFS_TOTAL_BYTES = 32 * 1024 * 1024
const MAX_CACHED_PACKED_REFS_ENTRIES = 4
const PACKED_REFS_IDLE_EVICT_MS = 60_000
const PACKED_REFS_RACY_MARGIN_MS = 2_000

const FALLBACK = Symbol('fallback')
type Fallback = typeof FALLBACK
type RefOidResult = string | null | Fallback
type PackedRefsStat = { mtimeMs: number; ctimeMs: number; size: number; ino: number }
type PackedRefsCacheEntry = PackedRefsStat & { lookup: PackedRefsLookup }

const packedRefsCache = new Map<string, PackedRefsCacheEntry>()
const inFlightPackedRefs = new Map<string, Promise<PackedRefsLookup | Fallback>>()
let packedRefsTotalBytes = 0
let packedRefsIdleTimer: ReturnType<typeof setTimeout> | undefined

function resetIdleTimer(): void {
  clearTimeout(packedRefsIdleTimer)
  packedRefsIdleTimer = undefined
  if (packedRefsCache.size === 0) {
    return
  }
  packedRefsIdleTimer = setTimeout(() => {
    packedRefsCache.clear()
    packedRefsTotalBytes = 0
    packedRefsIdleTimer = undefined
  }, PACKED_REFS_IDLE_EVICT_MS)
  packedRefsIdleTimer.unref?.()
}

function evictPackedRefs(cacheKey: string): void {
  const existing = packedRefsCache.get(cacheKey)
  if (existing) {
    packedRefsCache.delete(cacheKey)
    packedRefsTotalBytes = Math.max(0, packedRefsTotalBytes - existing.size)
  }
}

function cachePackedRefs(cacheKey: string, entry: PackedRefsCacheEntry): void {
  evictPackedRefs(cacheKey)
  packedRefsCache.set(cacheKey, entry)
  packedRefsTotalBytes += entry.size
  while (
    packedRefsCache.size > MAX_CACHED_PACKED_REFS_ENTRIES ||
    packedRefsTotalBytes > MAX_CACHED_PACKED_REFS_TOTAL_BYTES
  ) {
    const oldestKey = packedRefsCache.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    evictPackedRefs(oldestKey)
  }
  resetIdleTimer()
}

const sameStat = (a: PackedRefsStat, b: PackedRefsStat): boolean =>
  a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.size === b.size && a.ino === b.ino

function isSafeExactRef(ref: string): boolean {
  if (!isSafeRefName(ref) || ref.startsWith('-') || ref.split('/').includes('.')) {
    return false
  }
  for (let i = 0; i < ref.length; i += 1) {
    const code = ref.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      return false
    }
  }
  return true
}

const isDirError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'EISDIR'

async function readLooseRefOid(realCommonDir: string, ref: string): Promise<RefOidResult> {
  const refPath = join(realCommonDir, ...ref.split('/'))
  let buf: Buffer
  try {
    buf = await readFile(refPath)
  } catch (error) {
    return isDefinitiveAbsence(error) || isDirError(error) ? null : FALLBACK
  }
  if (CASE_SENSITIVE_LOOSE_REF_CHECK) {
    try {
      const physicalPath = await realpathNative(refPath)
      if (physicalPath !== refPath) {
        return physicalPath.toLowerCase() === refPath.toLowerCase() ? null : FALLBACK
      }
    } catch (error) {
      return isDefinitiveAbsence(error) ? null : FALLBACK
    }
  }
  const content = decodeTrimmedUtf8Buffer(buf)
  return OBJECT_ID_PATTERN.test(content) ? content : FALLBACK
}

async function readLooseRefsInto(
  realCommonDir: string,
  refs: readonly string[],
  tips: Map<string, string>,
  absent: string[]
): Promise<boolean> {
  const reads = await mapWithConcurrency(refs, LOOSE_REF_READ_CONCURRENCY, async (ref) => ({
    ref,
    oid: await readLooseRefOid(realCommonDir, ref)
  }))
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
    const stats = await stat(path)
    return stats.isFile() && stats.size <= MAX_CACHED_PACKED_REFS_BYTES ? stats : FALLBACK
  } catch (error) {
    return isDefinitiveAbsence(error) ? null : FALLBACK
  }
}

async function readPackedRefsLookup(realCommonDir: string): Promise<PackedRefsLookup | Fallback> {
  const cacheKey = normalizeConfigPathKey(realCommonDir)
  const packedRefsPath = join(realCommonDir, 'packed-refs')
  const miss = (absent: boolean): PackedRefsLookup | Fallback => {
    evictPackedRefs(cacheKey)
    resetIdleTimer()
    return absent ? emptyPackedRefsLookup() : FALLBACK
  }
  const before = await statPackedRefs(packedRefsPath)
  if (before === null || before === FALLBACK) {
    return miss(before === null)
  }
  const cached = packedRefsCache.get(cacheKey)
  if (
    cached &&
    sameStat(cached, before) &&
    Date.now() - before.mtimeMs >= PACKED_REFS_RACY_MARGIN_MS
  ) {
    packedRefsCache.delete(cacheKey)
    packedRefsCache.set(cacheKey, cached)
    resetIdleTimer()
    return cached.lookup
  }
  const inFlightKey = [cacheKey, before.mtimeMs, before.ctimeMs, before.size, before.ino].join('\0')
  const existing = inFlightPackedRefs.get(inFlightKey)
  if (existing) {
    return existing
  }
  const load = (async (): Promise<PackedRefsLookup | Fallback> => {
    let buf: Buffer
    try {
      buf = await readFile(packedRefsPath)
    } catch (error) {
      return miss(isDefinitiveAbsence(error))
    }
    const after = await statPackedRefs(packedRefsPath)
    if (after === null || after === FALLBACK) {
      return miss(after === null)
    }
    if (!sameStat(after, before) || buf.length !== after.size) {
      return FALLBACK
    }
    const lookup = createExactPackedRefsLookup(buf)
    const { mtimeMs, ctimeMs, size, ino } = after
    cachePackedRefs(cacheKey, { mtimeMs, ctimeMs, size, ino, lookup })
    return lookup
  })()
  inFlightPackedRefs.set(inFlightKey, load)
  try {
    return await load
  } finally {
    if (inFlightPackedRefs.get(inFlightKey) === load) {
      inFlightPackedRefs.delete(inFlightKey)
    }
  }
}

async function fillFromPacked(
  realCommonDir: string,
  refs: readonly string[],
  tips: Map<string, string>,
  cached?: PackedRefsLookup
): Promise<PackedRefsLookup | null> {
  const lookup = cached ?? (await readPackedRefsLookup(realCommonDir))
  if (lookup === FALLBACK) {
    return null
  }
  for (const ref of refs) {
    const oid = lookup.get(ref)
    if (oid === undefined) {
      continue
    }
    if (!OBJECT_ID_PATTERN.test(oid)) {
      return null
    }
    tips.set(ref, oid)
  }
  return lookup
}

async function resolveFilesBackendCommonDir(repoPath: string): Promise<string | null> {
  const located = await findEnclosingGitDir(repoPath, {})
  if (!located) {
    return null
  }
  const realCommonDir = await realpathNative(located.commonDir).catch(() => null)
  if (!realCommonDir) {
    return null
  }
  // Reftable repos store refs outside loose files and packed-refs; let Git read them.
  return stat(join(realCommonDir, 'reftable')).then(
    () => null,
    (error) => (isDefinitiveAbsence(error) ? realCommonDir : null)
  )
}

/**
 * Resolve exact local branch and remote-tracking OIDs from the Git files backend without spawning
 * `git for-each-ref`. Returns null to fall back to Git for non-local, reftable, or symref repos.
 */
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
  const remoteEntries = [...new Set(remoteNames)].map((remoteName) => ({
    remoteName,
    ref: `refs/remotes/${remoteName}/${branchName}`
  }))
  if (!isSafeExactRef(localRef) || remoteEntries.some(({ ref }) => !isSafeExactRef(ref))) {
    return null
  }
  const realCommonDir = await resolveFilesBackendCommonDir(repoPath)
  if (!realCommonDir) {
    return null
  }

  const originEntry = remoteEntries.find(({ remoteName }) => remoteName === 'origin')
  const phase1Refs = originEntry ? [localRef, originEntry.ref] : [localRef]
  const tips = new Map<string, string>()
  const phase1Absent: string[] = []
  if (!(await readLooseRefsInto(realCommonDir, phase1Refs, tips, phase1Absent))) {
    return null
  }
  // Stat packed-refs after loose ENOENT so a concurrent `git pack-refs` move is never missed.
  const phase1Packed =
    phase1Absent.length > 0 ? await fillFromPacked(realCommonDir, phase1Absent, tips) : undefined
  if (phase1Absent.length > 0 && !phase1Packed) {
    return null
  }
  if ((originEntry && tips.has(originEntry.ref)) || !tips.has(localRef)) {
    return tips
  }

  const looseRemoteDirs = await readdir(join(realCommonDir, 'refs', 'remotes')).then(
    (entries) => new Set(entries),
    (error) => (isDefinitiveAbsence(error) ? new Set<string>() : null)
  )
  if (!looseRemoteDirs) {
    return null
  }

  const looseCandidates: string[] = []
  const pendingPackedRefs: string[] = []
  for (const { remoteName, ref } of remoteEntries) {
    if (remoteName !== 'origin') {
      const target = looseRemoteDirs.has(remoteName.split('/')[0] ?? '')
        ? looseCandidates
        : pendingPackedRefs
      target.push(ref)
    }
  }
  if (
    looseCandidates.length > 0 &&
    !(await readLooseRefsInto(realCommonDir, looseCandidates, tips, pendingPackedRefs))
  ) {
    return null
  }
  if (
    pendingPackedRefs.length > 0 &&
    !(await fillFromPacked(
      realCommonDir,
      pendingPackedRefs,
      tips,
      looseCandidates.length === 0 ? phase1Packed : undefined
    ))
  ) {
    return null
  }
  return tips
}
