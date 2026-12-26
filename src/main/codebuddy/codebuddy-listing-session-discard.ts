import { lstat, open, readdir, realpath, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../shared/file-access/cross-platform-path'
import type { AcpListingSession } from '../acp/discovery/acp-model-discovery-policy'

const SESSION_ID = /^[0-9A-Za-z_-]{1,128}$/
const MAX_TRANSCRIPT_HEAD_BYTES = 256 * 1024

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

async function readBoundedHead(filePath: string): Promise<string | null> {
  const info = await lstat(filePath).catch(() => null)
  if (!info?.isFile()) {
    return null
  }
  const handle = await open(filePath, 'r').catch(() => null)
  if (!handle) {
    return null
  }
  try {
    const buffer = Buffer.alloc(Math.min(info.size, MAX_TRANSCRIPT_HEAD_BYTES))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close().catch(() => {})
  }
}

function transcriptContext(
  raw: string,
  sessionId: string
): { cwd: string | null; mismatchedId: boolean } {
  let cwd: string | null = null
  let mismatchedId = false
  for (const line of raw.split(/\r?\n/)) {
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
    const storedId =
      'sessionId' in record && typeof record.sessionId === 'string' ? record.sessionId.trim() : null
    if (storedId && storedId !== sessionId) {
      mismatchedId = true
    }
    if (!cwd && 'cwd' in record && typeof record.cwd === 'string' && record.cwd.trim()) {
      cwd = record.cwd.trim()
    }
  }
  return { cwd, mismatchedId }
}

async function findListingSessionFile(
  projectsDir: string,
  sessionId: string
): Promise<string | null> {
  const entries = await readdir(projectsDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue
    }
    const filePath = join(projectsDir, entry.name, `${sessionId}.jsonl`)
    const info = await lstat(filePath).catch(() => null)
    if (info?.isFile()) {
      return filePath
    }
  }
  return null
}

/** CodeBuddy cannot delete sessions over ACP, so remove only the listing transcript whose recorded
 *  cwd proves it came from this listing's private folder. */
export async function discardCodeBuddyListingSession({
  sessionId,
  cwd,
  accountHomePath
}: AcpListingSession): Promise<void> {
  if (!SESSION_ID.test(sessionId) || !cwd || !accountHomePath) {
    return
  }
  const filePath = await findListingSessionFile(join(accountHomePath, 'projects'), sessionId)
  if (!filePath) {
    return
  }
  const raw = await readBoundedHead(filePath)
  if (raw === null) {
    return
  }
  const context = transcriptContext(raw, sessionId)
  if (!context.cwd || context.mismatchedId) {
    return
  }
  if ((await canonicalComparisonPath(context.cwd)) !== (await canonicalComparisonPath(cwd))) {
    return
  }
  await rm(filePath, { force: true })
}
