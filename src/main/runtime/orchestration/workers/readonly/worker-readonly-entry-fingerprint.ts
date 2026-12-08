import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile, readlink } from 'node:fs/promises'
import path from 'node:path'
import {
  isDeletedPorcelainStatus,
  setOwnRecordEntry,
  type GitPorcelainEntry
} from './worker-readonly-porcelain'

const MAX_CONTENT_HASH_FILES = 500
const MAX_STREAM_HASH_BYTES = 16 * 1024 * 1024
const MAX_TOTAL_HASH_BYTES = 64 * 1024 * 1024
const MAX_NESTED_DIR_ENTRIES = 2000
const MAX_NESTED_DIR_DEPTH = 20

export const TRUNCATED_DIR_FINGERPRINT_PREFIX = 'dir-truncated:'

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

async function sha256FileStream(fullPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(fullPath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

async function fingerprintFile(
  fullPath: string,
  info: { mode: number; size: number; mtimeMs: number; ctimeMs: number },
  allowContentHash: boolean
): Promise<string> {
  const modeOctal = (info.mode & 0o7777).toString(8)
  const meta = `${modeOctal}:${info.size}:${Math.trunc(info.mtimeMs)}:${Math.trunc(info.ctimeMs)}`
  if (allowContentHash && info.size <= MAX_STREAM_HASH_BYTES) {
    const digest = await sha256FileStream(fullPath)
    return `file:${meta}:${digest}`
  }
  return `stat:${meta}`
}

async function readNestedGitState(rootPath: string): Promise<string | null> {
  const gitDir = path.join(rootPath, '.git')
  let headRaw: string
  try {
    headRaw = (await readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim()
  } catch {
    return null
  }
  let resolvedRef = ''
  if (headRaw.startsWith('ref:')) {
    const refName = headRaw.slice(4).trim()
    try {
      resolvedRef = (await readFile(path.join(gitDir, ...refName.split('/')), 'utf8')).trim()
    } catch {
      try {
        const packed = await readFile(path.join(gitDir, 'packed-refs'), 'utf8')
        const line = packed
          .split(/\r?\n/)
          .find((entry) => !entry.startsWith('#') && entry.endsWith(` ${refName}`))
        resolvedRef = line ? line.split(' ')[0] : ''
      } catch {
        resolvedRef = ''
      }
    }
  }
  let indexPart = ''
  try {
    const indexPath = path.join(gitDir, 'index')
    const info = await lstat(indexPath)
    indexPart = await fingerprintFile(indexPath, info, info.size <= 4 * 1024 * 1024)
  } catch {
    indexPart = ''
  }
  return `GITHEAD:${headRaw}|REF:${resolvedRef}|INDEX:${indexPart}`
}

/** `remaining` is shared by every directory of one capture, so many nested repos stay bounded. */
async function fingerprintDirectory(
  rootPath: string,
  budget: { remaining: number }
): Promise<string> {
  const hash = createHash('sha256')
  let visited = 0
  let truncated = false

  async function walk(dirPath: string, relPrefix: string, depth: number): Promise<void> {
    if (depth > MAX_NESTED_DIR_DEPTH || visited >= MAX_NESTED_DIR_ENTRIES) {
      truncated = true
      hash.update('truncated\0')
      return
    }
    const dirEntries = (await readdir(dirPath, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const dirent of dirEntries) {
      if (visited >= MAX_NESTED_DIR_ENTRIES) {
        truncated = true
        hash.update('truncated\0')
        return
      }
      if (dirent.name === '.git') {
        continue
      }
      visited += 1
      const fullPath = path.join(dirPath, dirent.name)
      const rel = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name
      try {
        const info = await lstat(fullPath)
        if (info.isSymbolicLink()) {
          hash.update(`L:${rel}:${await readlink(fullPath)}\0`)
        } else if (info.isFile()) {
          const canHash =
            visited <= MAX_CONTENT_HASH_FILES &&
            info.size <= MAX_STREAM_HASH_BYTES &&
            info.size <= budget.remaining
          if (canHash) {
            budget.remaining -= info.size
          }
          const fp = await fingerprintFile(fullPath, info, canHash)
          hash.update(`F:${rel}:${fp}\0`)
        } else if (info.isDirectory()) {
          hash.update(`D:${rel}:${(info.mode & 0o7777).toString(8)}\0`)
          await walk(fullPath, rel, depth + 1)
        }
      } catch {
        hash.update(`E:${rel}\0`)
      }
    }
  }

  await walk(rootPath, '', 0)
  const gitState = await readNestedGitState(rootPath)
  if (gitState) {
    hash.update(`${gitState}\0`)
  }
  const prefix = truncated ? TRUNCATED_DIR_FINGERPRINT_PREFIX : 'dir:'
  return `${prefix}${hash.digest('hex')}`
}

/**
 * Compare two entry fingerprints without false positives when an entry count crosses
 * `MAX_CONTENT_HASH_FILES` (`file:<meta>:<digest>` vs `stat:<meta>`).
 */
export function entryFingerprintsEqual(
  baseFp: string | undefined,
  currFp: string | undefined
): boolean {
  if (baseFp === currFp) {
    return true
  }
  if (!baseFp || !currFp) {
    return false
  }
  if (baseFp.startsWith('file:') && currFp.startsWith('file:')) {
    const baseParts = baseFp.split(':')
    const currParts = currFp.split(':')
    // Both have content digests: compare mode + sha256 (ignore mtime-only shifts).
    if (baseParts.length >= 6 && currParts.length >= 6) {
      return baseParts[1] === currParts[1] && baseParts[5] === currParts[5]
    }
    return false
  }
  const extractMeta = (fp: string): string | null => {
    const parts = fp.split(':')
    if ((parts[0] === 'file' && parts.length >= 6) || (parts[0] === 'stat' && parts.length >= 5)) {
      return parts.slice(1, 5).join(':')
    }
    return null
  }
  const baseMeta = extractMeta(baseFp)
  const currMeta = extractMeta(currFp)
  return baseMeta !== null && currMeta !== null && baseMeta === currMeta
}

/**
 * Fingerprint every non-deleted dirty/untracked entry relative to `repoRoot`.
 * Falls back uniformly to `stat:` when file count or total byte budget is exceeded.
 */
export async function fingerprintDirtyEntries(
  repoRoot: string,
  entries: Map<string, GitPorcelainEntry>
): Promise<Record<string, string> | undefined> {
  if (entries.size === 0) {
    return undefined
  }
  const stated: { relPath: string; fullPath: string; info: Stats }[] = []
  let totalHashBytes = 0
  for (const [relPath, entry] of entries) {
    if (isDeletedPorcelainStatus(entry.status) && !entry.statuses?.includes('??')) {
      continue
    }
    const fullPath = path.join(repoRoot, relPath)
    try {
      const info = await lstat(fullPath)
      stated.push({ relPath, fullPath, info })
      if (info.isFile() && info.size <= MAX_STREAM_HASH_BYTES) {
        totalHashBytes += info.size
      }
    } catch {
      // File may have vanished or be unreadable; git status and diffHash still cover tracked changes.
    }
  }
  const allowContentHash =
    entries.size <= MAX_CONTENT_HASH_FILES && totalHashBytes <= MAX_TOTAL_HASH_BYTES
  const hashes: Record<string, string> = {}
  const directoryBudget = { remaining: MAX_TOTAL_HASH_BYTES }
  for (const { relPath, fullPath, info } of stated) {
    try {
      if (info.isSymbolicLink()) {
        setOwnRecordEntry(hashes, relPath, `symlink:${sha256Text(await readlink(fullPath))}`)
      } else if (info.isFile()) {
        setOwnRecordEntry(hashes, relPath, await fingerprintFile(fullPath, info, allowContentHash))
      } else if (info.isDirectory()) {
        setOwnRecordEntry(hashes, relPath, await fingerprintDirectory(fullPath, directoryBudget))
      }
    } catch {
      // File may have vanished or be unreadable; git status and diffHash still cover tracked changes.
    }
  }
  return Object.keys(hashes).length > 0 ? hashes : undefined
}
