import type { BigIntStats } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import type { FileFacts } from './codex-account-history-cleanup-manifest'

/**
 * Beside the manifest: what the last shared pass wrote into it, so a repeat pass can tell from a
 * stat and this small file, never parsing the manifest, that rewriting it would add only a count.
 */
export const HISTORY_CLEANUP_STAMP = '.orca-history-cleanup-stamp.json'

type ManifestIdentity = { ino: string; size: string; mtimeNs: string }

type CleanupStamp = {
  version: 1
  /** The manifest file that pass wrote; any later write, by any build, gives it another one. */
  manifest: ManifestIdentity
  storeHome: string
  databases: FileFacts[]
}

function identityOf(stats: BigIntStats): ManifestIdentity {
  return { ino: String(stats.ino), size: String(stats.size), mtimeNs: String(stats.mtimeNs) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isCleanupStamp(value: unknown): value is CleanupStamp {
  return (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.storeHome === 'string' &&
    isRecord(value.manifest) &&
    typeof value.manifest.ino === 'string' &&
    typeof value.manifest.size === 'string' &&
    typeof value.manifest.mtimeNs === 'string' &&
    Array.isArray(value.databases) &&
    value.databases.every(
      (facts) =>
        isRecord(facts) &&
        typeof facts.path === 'string' &&
        typeof facts.bytes === 'number' &&
        typeof facts.mtimeMs === 'number'
    )
  )
}

export async function readCleanupStamp(accountHome: string): Promise<CleanupStamp | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(accountHome, HISTORY_CLEANUP_STAMP), 'utf8')
    )
    return isCleanupStamp(parsed) ? parsed : null
  } catch (error) {
    if (error instanceof SyntaxError || isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export function serializeCleanupStamp(
  manifest: BigIntStats,
  storeHome: string,
  databases: FileFacts[]
): string {
  const stamp: CleanupStamp = { version: 1, manifest: identityOf(manifest), storeHome, databases }
  return JSON.stringify(stamp)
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
