import { open, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { openDirectory } from '../../../../shared/open-directory'

// Batch refills to avoid libuv round-trip timeouts without large DT_UNKNOWN sync-stat bursts.
const PACK_INDEX_PROBE_BUFFER_SIZE = 1_024
// Blobless partial clones accumulate 3–4 files per pack (.pack/.idx/.promisor/.rev).
export const PACK_INDEX_PROBE_ENTRY_LIMIT = 524_288
export const PACK_INDEX_PROBE_TIMEOUT_MS = 5_000
export const PACK_INDEX_TIMEOUT_MS = 180_000
// Suppress back-to-back rescans of a timed-out pack directory across repack and MIDX phases in the same attempt.
const PROBE_TIMEOUT_MEMO_MS = 30_000

export type PackDirectoryProbeResult = {
  packCountFloor: number
  eligiblePackCountFloor: number
  eligiblePackCountExact: number
  hasPromisorPacks: boolean
  hasPackBitmap: boolean
  hasMultiPackIndex: boolean
  protected: boolean
  timedOut: boolean
}

const probeCache = new BoundedMap<
  string,
  { threshold: number; recordedAt: number; result: PackDirectoryProbeResult }
>({
  maxEntries: 8
})

export function clearRepoPackIndexProbeCache(): void {
  probeCache.clear()
}

/** Reuse a same-stamp pack-directory probe across repack and MIDX phases so 64–127 pack repos and timeouts are scanned once. */
export async function probeRepoPackIndexDirectoryCached(
  directory: string,
  stamp: string,
  packThreshold: number,
  signal: AbortSignal
): Promise<PackDirectoryProbeResult> {
  const key = `${directory}::${stamp}`
  const cached = probeCache.get(key)
  if (cached) {
    if (cached.result.timedOut) {
      if (Date.now() - cached.recordedAt < PROBE_TIMEOUT_MEMO_MS) {
        return cached.result
      }
      probeCache.delete(key)
    } else if (cached.threshold >= packThreshold) {
      return {
        ...cached.result,
        packCountFloor: Math.min(packThreshold, cached.result.packCountFloor),
        eligiblePackCountFloor: Math.min(packThreshold, cached.result.eligiblePackCountFloor)
      }
    }
  }
  const result = await probeRepoPackIndexDirectory(directory, packThreshold, signal)
  if (!signal.aborted) {
    probeCache.set(key, { threshold: packThreshold, recordedAt: Date.now(), result })
  }
  return result
}

/** Filesystem-only gate on an already-resolved common dir so small stores skip every Git probe. */
export async function readPackStoreCount(
  commonDir: string,
  packThreshold: number,
  signal: AbortSignal,
  kind: 'all' | 'eligible'
): Promise<number | undefined> {
  const directory = (isWindowsAbsolutePathLike(commonDir) ? win32 : posix).join(
    commonDir,
    'objects',
    'pack'
  )
  const stamp = await readRepoPackDirectoryStamp(directory)
  if (!stamp) {
    return 0
  }
  const probe = await probeRepoPackIndexDirectoryCached(directory, stamp, packThreshold, signal)
  if (probe.timedOut || probe.protected) {
    return undefined
  }
  return kind === 'eligible' ? probe.eligiblePackCountExact : probe.packCountFloor
}

export async function isPackStoreBelowThreshold(
  commonDir: string,
  packThreshold: number,
  signal: AbortSignal
): Promise<boolean> {
  const count = await readPackStoreCount(commonDir, packThreshold, signal, 'all')
  return count !== undefined && count < packThreshold
}

export function isMissingPackIndexPath(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export async function readRepoPackDirectoryStamp(directory: string): Promise<string | undefined> {
  try {
    const value = await stat(directory, { bigint: true })
    return `${value.dev}:${value.ino}:${value.mtimeNs}:${value.ctimeNs}`
  } catch (error) {
    if (isMissingPackIndexPath(error)) {
      return undefined
    }
    throw error
  }
}

async function hasUnsupportedPackIndex(directory: string): Promise<boolean> {
  const paths = isWindowsAbsolutePathLike(directory) ? win32 : posix
  const handle = await open(paths.join(directory, 'multi-pack-index'), 'r').catch(
    (error: unknown) => {
      if (isMissingPackIndexPath(error)) {
        return undefined
      }
      throw error
    }
  )
  if (!handle) {
    return false
  }
  try {
    const header = Buffer.alloc(12)
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    const hashBytes = header[5] === 1 ? 20 : header[5] === 2 ? 32 : 0
    const chunks = header[6] ?? 0
    const size = (await handle.stat()).size
    if (
      bytesRead !== header.length ||
      header.subarray(0, 4).toString() !== 'MIDX' ||
      header[4] !== 1 ||
      !hashBytes ||
      chunks < 4 ||
      header[7] !== 0 ||
      size < 12 + (chunks + 1) * 12 + 1024 + hashBytes
    ) {
      return true
    }
    const trailer = Buffer.alloc(hashBytes)
    return (await handle.read(trailer, 0, hashBytes, size - hashBytes)).bytesRead !== hashBytes
  } finally {
    await handle.close()
  }
}

/** A capped name walk protects every retained bitmap, including an older index's bitmap. */
export async function probeRepoPackIndexDirectory(
  directory: string,
  packThreshold: number,
  signal: AbortSignal
): Promise<PackDirectoryProbeResult> {
  if (signal.aborted) {
    return {
      packCountFloor: 0,
      eligiblePackCountFloor: 0,
      eligiblePackCountExact: 0,
      hasPromisorPacks: false,
      hasPackBitmap: false,
      hasMultiPackIndex: false,
      protected: false,
      timedOut: true
    }
  }
  const startedAt = Date.now()
  const entries = await openDirectory(directory, { bufferSize: PACK_INDEX_PROBE_BUFFER_SIZE })
  let visited = 0
  let packCountFloor = 0
  let hasPromisorPacks = false
  let hasPackBitmap = false
  let hasMultiPackIndex = false
  // Track pack vs idx vs kept/cruft stems so orphan, kept, cruft, and temp packs never inflate geometric repack counts.
  // Never case-fold Linux-backed WSL UNC shares even when accessed from Windows.
  const caseInsensitive =
    !isWslUncPath(directory) &&
    (process.platform === 'darwin' ||
      process.platform === 'win32' ||
      isWindowsAbsolutePathLike(directory))
  const packStems = new Set<string>()
  const idxStems = new Set<string>()
  const excludedStems = new Set<string>()
  const countEligibleExact = (): number => {
    let eligible = 0
    for (const stem of packStems) {
      if (idxStems.has(stem) && !excludedStems.has(stem)) {
        eligible += 1
      }
    }
    return eligible
  }
  const makeResult = (isProtected: boolean, timedOut: boolean): PackDirectoryProbeResult => {
    const exact = countEligibleExact()
    return {
      packCountFloor,
      eligiblePackCountFloor: Math.min(packThreshold, exact),
      eligiblePackCountExact: exact,
      hasPromisorPacks,
      hasPackBitmap,
      hasMultiPackIndex,
      protected: isProtected,
      timedOut
    }
  }
  for await (const entry of entries) {
    if (signal.aborted) {
      return makeResult(false, true)
    }
    const name = caseInsensitive ? entry.name.toLowerCase() : entry.name
    if (
      name === 'multi-pack-index.d' ||
      (name.startsWith('multi-pack-index') && name.endsWith('.bitmap')) ||
      (name === 'multi-pack-index' && !entry.isFile())
    ) {
      return makeResult(true, false)
    }
    if (Date.now() - startedAt >= PACK_INDEX_PROBE_TIMEOUT_MS) {
      return makeResult(false, true)
    }
    if (visited >= PACK_INDEX_PROBE_ENTRY_LIMIT) {
      return makeResult(true, false)
    }
    if (entry.isFile() || entry.isSymbolicLink()) {
      if (name === 'multi-pack-index') {
        hasMultiPackIndex = true
      } else if (name.endsWith('.pack')) {
        packCountFloor = Math.min(packThreshold, packCountFloor + 1)
        if (!name.startsWith('.tmp-')) {
          packStems.add(name.slice(0, -'.pack'.length))
        }
      } else if (name.endsWith('.idx')) {
        if (!name.startsWith('.tmp-')) {
          idxStems.add(name.slice(0, -'.idx'.length))
        }
      } else if (name.endsWith('.keep')) {
        excludedStems.add(name.slice(0, -'.keep'.length))
      } else if (name.endsWith('.mtimes')) {
        excludedStems.add(name.slice(0, -'.mtimes'.length))
      } else if (name.endsWith('.promisor')) {
        hasPromisorPacks = true
      } else if (name.endsWith('.bitmap')) {
        hasPackBitmap = true
      }
    }
    visited += 1
  }
  if (signal.aborted) {
    return makeResult(false, true)
  }
  return makeResult(await hasUnsupportedPackIndex(directory), false)
}
