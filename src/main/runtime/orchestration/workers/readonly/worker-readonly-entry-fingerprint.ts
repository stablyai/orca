import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile, readlink } from 'node:fs/promises'
import path from 'node:path'
import {
  isDeletedPorcelainStatus,
  parseGitPorcelainEntries,
  setOwnRecordEntry,
  type GitPorcelainEntry
} from './worker-readonly-porcelain'

/** Runs a read-only Git command in `cwd` and returns its stdout. */
export type ReadOnlyGitRunner = (args: string[], cwd: string) => Promise<string>

/** Shared by every directory of one capture, so many nested repos stay bounded. */
type FingerprintContext = { git: ReadOnlyGitRunner; budget: { remaining: number } }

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
  return `GITHEAD:${headRaw}|REF:${resolvedRef}`
}

/** Content-hashed files compare by mode and digest, as `entryFingerprintsEqual` does. */
function stableFingerprint(fp: string): string {
  const parts = fp.split(':')
  return parts[0] === 'file' && parts.length >= 6 ? `file:${parts[1]}:${parts[5]}` : fp
}

/**
 * A nested repository by its own Git state: HEAD, its `git status` (no optional locks), and the
 * dirty and untracked entries that status names. Its index, which a read-only `git status`
 * refreshes, and its Git-ignored files stay out, as they do for the outer repository. Null when
 * Git can't read it.
 */
async function fingerprintNestedRepository(
  rootPath: string,
  context: FingerprintContext,
  depth: number
): Promise<string | null> {
  const optional = (args: string[]) =>
    context.git(['--no-optional-locks', ...args], rootPath).catch(() => '')
  let porcelain: string
  try {
    porcelain = await context.git(
      ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall'],
      rootPath
    )
  } catch {
    return null
  }
  const [head, headRef] = await Promise.all([
    optional(['rev-parse', '--verify', '-q', 'HEAD']),
    optional(['symbolic-ref', '-q', 'HEAD'])
  ])
  const hash = createHash('sha256')
  hash.update(`HEAD:${head.trim()}|REF:${headRef.trim()}\0STATUS:${porcelain}\0`)
  const entries = [...parseGitPorcelainEntries(porcelain)].sort(([a], [b]) => a.localeCompare(b))
  const truncated = entries.length > MAX_NESTED_DIR_ENTRIES
  const kept = new Map(entries.slice(0, MAX_NESTED_DIR_ENTRIES))
  const fingerprints = (await fingerprintEntries(rootPath, kept, context, depth + 1)) ?? {}
  for (const [rel] of kept) {
    const fp = Object.hasOwn(fingerprints, rel) ? fingerprints[rel] : 'absent'
    hash.update(`E:${rel}:${stableFingerprint(fp)}\0`)
  }
  const nestedTruncated = Object.values(fingerprints).some((fp) =>
    fp.startsWith(TRUNCATED_DIR_FINGERPRINT_PREFIX)
  )
  const prefix = truncated || nestedTruncated ? TRUNCATED_DIR_FINGERPRINT_PREFIX : 'dir:'
  return `${prefix}${hash.digest('hex')}`
}

async function fingerprintDirectory(
  rootPath: string,
  context: FingerprintContext,
  depth: number
): Promise<string> {
  if (depth > MAX_NESTED_DIR_DEPTH) {
    return `${TRUNCATED_DIR_FINGERPRINT_PREFIX}depth`
  }
  const nested = await lstat(path.join(rootPath, '.git')).then(
    () => fingerprintNestedRepository(rootPath, context, depth),
    () => null
  )
  if (nested) {
    return nested
  }
  const { budget } = context
  const hash = createHash('sha256')
  let visited = 0
  let truncated = false

  async function walk(dirPath: string, relPrefix: string, level: number): Promise<void> {
    if (level > MAX_NESTED_DIR_DEPTH || visited >= MAX_NESTED_DIR_ENTRIES) {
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
          await walk(fullPath, rel, level + 1)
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
export function fingerprintDirtyEntries(
  repoRoot: string,
  entries: Map<string, GitPorcelainEntry>,
  git: ReadOnlyGitRunner
): Promise<Record<string, string> | undefined> {
  return fingerprintEntries(
    repoRoot,
    entries,
    { git, budget: { remaining: MAX_TOTAL_HASH_BYTES } },
    0
  )
}

async function fingerprintEntries(
  repoRoot: string,
  entries: Map<string, GitPorcelainEntry>,
  context: FingerprintContext,
  depth: number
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
  // The capture's own entries keep their budget; nested repositories share the directories' one.
  const allowContentHash =
    entries.size <= MAX_CONTENT_HASH_FILES &&
    totalHashBytes <= (depth === 0 ? MAX_TOTAL_HASH_BYTES : context.budget.remaining)
  if (allowContentHash && depth > 0) {
    context.budget.remaining -= totalHashBytes
  }
  const hashes: Record<string, string> = {}
  for (const { relPath, fullPath, info } of stated) {
    try {
      if (info.isSymbolicLink()) {
        setOwnRecordEntry(hashes, relPath, `symlink:${sha256Text(await readlink(fullPath))}`)
      } else if (info.isFile()) {
        setOwnRecordEntry(hashes, relPath, await fingerprintFile(fullPath, info, allowContentHash))
      } else if (info.isDirectory()) {
        setOwnRecordEntry(hashes, relPath, await fingerprintDirectory(fullPath, context, depth))
      }
    } catch {
      // File may have vanished or be unreadable; git status and diffHash still cover tracked changes.
    }
  }
  return Object.keys(hashes).length > 0 ? hashes : undefined
}
