import type { BigIntStats } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileFacts } from './codex-account-history-cleanup-manifest'
import { isFileFacts } from './codex-account-history-cleanup-manifest-shape'

/** What the last shared pass wrote into the manifest, so a repeat pass needn't parse it to skip. */
export const HISTORY_CLEANUP_STAMP = '.orca-history-cleanup-stamp.json'

type ManifestIdentity = { ino: string; size: string; mtimeNs: string }

// Under a day, the shortest window an older build's cleanup allowed since `lastSharedAt`; the jitter
// keeps one launch from recounting every home at once. A lower count only delays deletion.
const RECOUNT_MS = 4 * 60 * 60_000
const RECOUNT_JITTER_MS = 2 * 60 * 60_000

type CleanupStamp = {
  version: 1
  /** The manifest file that pass wrote; any later write, by any build, gives it another one. */
  manifest: ManifestIdentity
  storeHome: string
  databases: FileFacts[]
  /** A shared pass after this counts again. */
  recountAt: number
}

function identityOf(stats: BigIntStats): ManifestIdentity {
  return { ino: String(stats.ino), size: String(stats.size), mtimeNs: String(stats.mtimeNs) }
}

function isManifestIdentity(value: unknown): value is ManifestIdentity {
  return (
    typeof value === 'object' &&
    value !== null &&
    'ino' in value &&
    typeof value.ino === 'string' &&
    'size' in value &&
    typeof value.size === 'string' &&
    'mtimeNs' in value &&
    typeof value.mtimeNs === 'string'
  )
}

function isCleanupStamp(value: unknown): value is CleanupStamp {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    value.version === 1 &&
    'storeHome' in value &&
    typeof value.storeHome === 'string' &&
    'recountAt' in value &&
    typeof value.recountAt === 'number' &&
    'manifest' in value &&
    isManifestIdentity(value.manifest) &&
    'databases' in value &&
    Array.isArray(value.databases) &&
    value.databases.every(isFileFacts)
  )
}

/** Only a hint: an unreadable stamp means the pass is counted, never that it fails. */
export async function readCleanupStamp(accountHome: string): Promise<CleanupStamp | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(accountHome, HISTORY_CLEANUP_STAMP), 'utf8')
    )
    return isCleanupStamp(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function serializeCleanupStamp(
  manifest: BigIntStats,
  storeHome: string,
  databases: FileFacts[],
  now = Date.now()
): string {
  const stamp: CleanupStamp = {
    version: 1,
    manifest: identityOf(manifest),
    storeHome,
    databases,
    recountAt: now + RECOUNT_MS + Math.floor(Math.random() * RECOUNT_JITTER_MS)
  }
  return JSON.stringify(stamp)
}

/** False once due, or when the clock moved back past any stamp this build writes. */
export function isBeforeRecount(stamp: CleanupStamp, now = Date.now()): boolean {
  const remaining = stamp.recountAt - now
  return remaining > 0 && remaining <= RECOUNT_MS + RECOUNT_JITTER_MS
}

export function isStampOfManifest(stamp: CleanupStamp, manifest: BigIntStats): boolean {
  const identity = identityOf(manifest)
  return (
    stamp.manifest.ino === identity.ino &&
    stamp.manifest.size === identity.size &&
    stamp.manifest.mtimeNs === identity.mtimeNs
  )
}

function factsKey(facts: FileFacts): string {
  return `${facts.path}\0${facts.bytes}\0${facts.mtimeMs}`
}

export function isSameFileFacts(left: FileFacts[], right: FileFacts[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  const keys = new Set(left.map(factsKey))
  return right.every((facts) => keys.has(factsKey(facts)))
}
