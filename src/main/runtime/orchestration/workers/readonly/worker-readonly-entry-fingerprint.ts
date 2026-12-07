import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile, readlink } from 'node:fs/promises'
import path from 'node:path'
import { isDeletedPorcelainStatus, type GitPorcelainEntry } from './worker-readonly-porcelain'

const MAX_CONTENT_HASH_FILES = 500
const MAX_STREAM_HASH_BYTES = 16 * 1024 * 1024
const MAX_NESTED_DIR_ENTRIES = 500
const MAX_NESTED_DIR_DEPTH = 12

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
  if (allowContentHash && info.size <= MAX_STREAM_HASH_BYTES) {
    const digest = await sha256FileStream(fullPath)
    return `file:${modeOctal}:${digest}`
  }
  return `stat:${modeOctal}:${info.size}:${Math.trunc(info.mtimeMs)}:${Math.trunc(info.ctimeMs)}`
}

async function fingerprintDirectory(rootPath: string): Promise<string> {
  const hash = createHash('sha256')
  let visited = 0

  async function walk(dirPath: string, relPrefix: string, depth: number): Promise<void> {
    if (depth > MAX_NESTED_DIR_DEPTH || visited >= MAX_NESTED_DIR_ENTRIES) {
      hash.update('truncated\0')
      return
    }
    const dirEntries = (await readdir(dirPath, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const dirent of dirEntries) {
      if (visited >= MAX_NESTED_DIR_ENTRIES) {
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
          const fp = await fingerprintFile(fullPath, info, visited <= MAX_CONTENT_HASH_FILES)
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
  try {
    const nestedHead = await readFile(path.join(rootPath, '.git', 'HEAD'), 'utf8')
    hash.update(`GITHEAD:${nestedHead}\0`)
  } catch {
    // Not a nested git repository or HEAD unreadable.
  }
  return `dir:${hash.digest('hex')}`
}

/**
 * Fingerprint every non-deleted dirty/untracked entry relative to `repoRoot`.
 * Includes file mode (`chmod +x`), hashes up to 16 MiB per file (stat fallback above),
 * never drops entries past 200 files, and recursively fingerprints untracked nested repos.
 */
export async function fingerprintDirtyEntries(
  repoRoot: string,
  entries: Map<string, GitPorcelainEntry>
): Promise<Record<string, string> | undefined> {
  if (entries.size === 0) {
    return undefined
  }
  const hashes: Record<string, string> = {}
  let hashedCount = 0
  for (const [relPath, entry] of entries) {
    if (isDeletedPorcelainStatus(entry.status)) {
      continue
    }
    const fullPath = path.join(repoRoot, relPath)
    try {
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        hashes[relPath] = `symlink:${sha256Text(await readlink(fullPath))}`
      } else if (info.isFile()) {
        const allowHash = hashedCount < MAX_CONTENT_HASH_FILES
        hashes[relPath] = await fingerprintFile(fullPath, info, allowHash)
        if (allowHash && info.size <= MAX_STREAM_HASH_BYTES) {
          hashedCount += 1
        }
      } else if (info.isDirectory()) {
        hashes[relPath] = await fingerprintDirectory(fullPath)
      }
    } catch {
      // File may have vanished or be unreadable; git status and diffHash still cover tracked changes.
    }
  }
  return Object.keys(hashes).length > 0 ? hashes : undefined
}
