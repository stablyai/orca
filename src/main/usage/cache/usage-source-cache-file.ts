import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'
import type { Stats } from 'node:fs'
import { lstat, mkdir } from 'node:fs/promises'
import { dirname, join, parse } from 'node:path'
import { threadId } from 'node:worker_threads'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles,
  writeFileDurable,
  type DurableFilePayload
} from '../../filesystem/durable-file-write'
import { parseBatchedSourceCacheJson } from './batched-source-cache-json'
import { encodeUsageCacheJson, parseUsageCacheJson, readUsageCacheJson } from './usage-cache-json'
import { decodedUsageCacheText, publishGzipUsageCache } from './usage-cache-gzip'
import {
  invalidateUsageSourceAttribution,
  markForReread,
  reattributeUsageSourcesForWorktrees,
  restoreMissingWorktreeTargets
} from '../worktree-attribution/usage-attribution-invalidation'

const ATTRIBUTION_VERSION = 1

// Only scans need bulky per-source records; worker-owned sidecars keep them off main.

/** Where one provider's per-source scan cache lives, and the worktrees this scan attributes against. */
export type UsageSourceCacheRef = {
  path: string
  schemaVersion: number
  worktreeFingerprint: string | null
  /** Set by the scan worker, whose local days the records hold. */
  timeZone?: string
}

export type UsageCacheSplitRequest = { cacheFile: string; sourceKey: string; providerId?: 'claude' }
export type UsageCacheSplitResult = {
  reportText: string | null
  migrated: boolean
  reportIntegrityVerified?: boolean
}

export function usageSourceCachePath(cacheFile: string): string {
  const { dir, name } = parse(cacheFile)
  return join(dir, `${name}-sources.json`)
}

/** The last scan's records still attributed correctly; none when unreadable or from another schema. */
export async function readUsageSourceCache<T>(
  ref: UsageSourceCacheRef,
  worktrees?: UsageScanWorktreeRef[]
): Promise<T[]> {
  return (await loadUsageSourceCache<T>(ref, undefined, worktrees)).sources
}

type UsageSourceDocument<T> = {
  schemaVersion: number
  attributionVersion?: number
  worktreeFingerprint: string | null
  sources: T[]
  timeZone?: string
}

type LoadedUsageSourceCache<T> = {
  sources: T[]
  unchangedGzip?: Stats
}

export async function loadUsageSourceCache<T>(
  ref: UsageSourceCacheRef,
  mode?: 'batched',
  worktrees?: UsageScanWorktreeRef[]
): Promise<LoadedUsageSourceCache<T>> {
  try {
    let gzip: Stats | undefined
    const chunks = decodedUsageCacheText(ref.path, (info) => {
      gzip = info
    })
    const parsed =
      mode === 'batched'
        ? await parseBatchedSourceCacheJson<UsageSourceDocument<T>>(chunks, ref)
        : await parseUsageCacheJson<UsageSourceDocument<T>>(chunks)
    if (parsed?.schemaVersion !== ref.schemaVersion || !Array.isArray(parsed.sources)) {
      return { sources: [] }
    }
    // A sidecar can commit before its report. Check its own attribution fingerprint.
    const valid = parsed.sources.filter(isSourceRecord)
    const cachedFingerprint =
      typeof parsed.worktreeFingerprint === 'string' ? parsed.worktreeFingerprint : null
    restoreMissingWorktreeTargets(worktrees, ref, cachedFingerprint)
    if (parsed.timeZone !== ref.timeZone) {
      return { sources: valid.map(markForReread) }
    }
    const sources = await reattributeUsageSourcesForWorktrees(
      valid,
      cachedFingerprint,
      ref.worktreeFingerprint
    )
    if (ref.worktreeFingerprint !== null && parsed.attributionVersion !== ATTRIBUTION_VERSION) {
      return { sources: invalidateUsageSourceAttribution(sources) }
    }
    const unchanged =
      parsed.worktreeFingerprint === ref.worktreeFingerprint &&
      sources.length === parsed.sources.length &&
      sources.every((source, index) => source === parsed.sources[index])
    return { sources, unchangedGzip: unchanged ? gzip : undefined }
  } catch {
    return { sources: [] }
  }
}

// Only use with scanners that return original records exclusively for unchanged files.
export async function canKeepUsageSourceCache<T>(
  path: string,
  previous: LoadedUsageSourceCache<T>,
  processed: readonly T[]
): Promise<boolean> {
  const original = previous.unchangedGzip
  if (
    !original ||
    processed.length !== previous.sources.length ||
    !processed.every((file, index) => file === previous.sources[index])
  ) {
    return false
  }
  const current = await lstat(path).catch(() => null)
  if (
    !current?.isFile() ||
    current.nlink !== 1 ||
    (process.platform !== 'win32' && (current.mode & 0o7777) !== 0o600) ||
    current.dev !== original.dev ||
    current.ino !== original.ino ||
    current.ctimeMs !== original.ctimeMs ||
    current.mtimeMs !== original.mtimeMs ||
    current.size !== original.size
  ) {
    return false
  }
  await removeStaleDurableWriteTempFiles(path)
  return true
}

// One unreadable entry would otherwise fail every later scan, since a failed scan never rewrites the sidecar.
function isSourceRecord(source: unknown): boolean {
  return typeof source === 'object' && source !== null && !Array.isArray(source)
}

export async function writeUsageSourceCache(
  ref: UsageSourceCacheRef,
  sources: readonly unknown[]
): Promise<void> {
  const encode = () =>
    encodeUsageCacheJson({
      schemaVersion: ref.schemaVersion,
      worktreeFingerprint: ref.worktreeFingerprint,
      sources,
      // After `sources`: the batched reader matches the exact text before them.
      attributionVersion: ATTRIBUTION_VERSION,
      timeZone: ref.timeZone
    })
  if (!(await publishGzipUsageCache(ref.path, encode()))) {
    await writeUsageSourceCacheData(ref, encode())
  }
}

export async function writeUsageSourceCacheData(
  ref: UsageSourceCacheRef,
  data: DurableFilePayload
): Promise<void> {
  await mkdir(dirname(ref.path), { recursive: true }).catch(() => {})
  // Reclaim old durable-write temps left by workers terminated mid-write.
  await removeStaleDurableWriteTempFiles(ref.path)
  await writeFileDurable(
    durableWriteTempPath(ref.path, threadId > 0 ? String(threadId) : undefined),
    ref.path,
    data,
    0o600
  )
}

/** Move legacy inline source records to the sidecar so main parses only the compact report. */
export async function splitUsageCacheFile(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  let parsed: Record<string, unknown> | null
  try {
    parsed = await readUsageCacheJson<Record<string, unknown>>(request.cacheFile)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { reportText: null, migrated: false }
    }
    throw error
  }
  const sources = parsed?.[request.sourceKey]
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(sources)) {
    return { reportText: JSON.stringify(parsed), migrated: false }
  }
  const { [request.sourceKey]: _sources, ...report } = parsed
  await writeUsageSourceCache(
    {
      path: usageSourceCachePath(request.cacheFile),
      schemaVersion: typeof report.schemaVersion === 'number' ? report.schemaVersion : 0,
      worktreeFingerprint:
        typeof report.worktreeFingerprint === 'string' ? report.worktreeFingerprint : null
    },
    invalidateUsageSourceAttribution(sources)
  )
  return { reportText: JSON.stringify(report), migrated: true }
}
