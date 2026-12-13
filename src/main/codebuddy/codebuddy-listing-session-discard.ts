import { createInterface } from 'node:readline'
import { lstat, open, readdir, realpath, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../shared/file-access/cross-platform-path'
import { CODEBUDDY_CWD_BUCKET_LAYOUT } from '../ai-vault/scope/session-cwd-bucket-layouts'
import type { AcpListingSession } from '../acp/discovery/acp-model-discovery-policy'

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Listing transcripts are tiny; refuse oversized files before buffering lines. */
const MAX_TRANSCRIPT_BYTES = 256 * 1024

function stripWindowsExtendedPrefix(targetPath: string): string {
  if (/^\\\\\?\\UNC\\/i.test(targetPath)) {
    return `\\\\${targetPath.slice(8)}`
  }
  return targetPath.replace(/^\\\\\?\\/, '')
}

async function canonicalComparisonPath(targetPath: string): Promise<string> {
  const unprefixed = stripWindowsExtendedPrefix(targetPath)
  const resolved = await realpath(unprefixed).catch(() =>
    isWindowsAbsolutePathLike(unprefixed) ? unprefixed : resolve(unprefixed)
  )
  return normalizeRuntimePathForComparison(stripWindowsExtendedPrefix(resolved))
}

async function readListingCwdFromTranscript(filePath: string): Promise<string | null> {
  const preInfo = await lstat(filePath).catch(() => null)
  if (!preInfo || !preInfo.isFile() || preInfo.size > MAX_TRANSCRIPT_BYTES) {
    return null
  }
  let handle
  try {
    handle = await open(filePath, 'r')
    const info = await handle.stat()
    if (!info.isFile() || info.size > MAX_TRANSCRIPT_BYTES) {
      return null
    }
    const lines = createInterface({
      input: handle.createReadStream({ encoding: 'utf8' }),
      crlfDelay: Infinity
    })
    for await (const line of lines) {
      if (!line.trim()) {
        continue
      }
      let record: unknown
      try {
        record = JSON.parse(line)
      } catch {
        continue
      }
      if (!record || typeof record !== 'object') {
        continue
      }
      if (!('cwd' in record)) {
        continue
      }
      const cwd = record.cwd
      if (typeof cwd === 'string' && cwd.trim()) {
        return cwd.trim()
      }
    }
    return null
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** CodeBuddy cannot delete sessions over ACP, so a listing session is removed from disk after exit
 *  only when its project bucket and transcript cwd prove it belongs to the listing's private folder. */
export async function discardCodeBuddyListingSession({
  sessionId,
  cwd,
  accountHomePath
}: AcpListingSession): Promise<void> {
  if (!SESSION_ID.test(sessionId) || !cwd || !accountHomePath) {
    return
  }
  const projectsDir = join(accountHomePath, 'projects')
  const prefixes = new Set(CODEBUDDY_CWD_BUCKET_LAYOUT.encodeScopePrefixes(cwd))
  if (prefixes.size === 0) {
    return
  }
  const listingCwd = await canonicalComparisonPath(cwd)
  const entries = await readdir(projectsDir, { withFileTypes: true }).catch(() => null)
  if (!entries) {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !CODEBUDDY_CWD_BUCKET_LAYOUT.isDirInScope(entry.name, prefixes)) {
      continue
    }
    const sessionFile = join(projectsDir, entry.name, `${sessionId}.jsonl`)
    const recordedCwd = await readListingCwdFromTranscript(sessionFile)
    if (!recordedCwd) {
      continue
    }
    if ((await canonicalComparisonPath(recordedCwd)) !== listingCwd) {
      continue
    }
    await rm(sessionFile, { force: true })
    const projectDir = join(projectsDir, entry.name)
    const remaining = await readdir(projectDir).catch(() => null)
    if (remaining?.length === 0) {
      await rm(projectDir, { recursive: true, force: true })
    }
  }
}
