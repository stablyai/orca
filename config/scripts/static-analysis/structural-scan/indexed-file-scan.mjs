import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import path from 'node:path'

function gitFields(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024
  })
    .split('\0')
    .filter(Boolean)
}

function lstatIfPresent(file) {
  try {
    return lstatSync(file, { throwIfNoEntry: false })
  } catch (error) {
    // A parent directory was replaced by a file.
    if (error.code === 'ENOTDIR') {
      return undefined
    }
    throw error
  }
}

function isRegularFile(file) {
  return lstatIfPresent(file)?.isFile() ?? false
}

function fileStamp(file) {
  const info = lstatIfPresent(file)
  return info ? `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}` : null
}

/** Paths whose working-tree content the index does not vouch for. */
function listUnindexedFiles(root, scanPaths) {
  return gitFields(root, [
    'status',
    '--porcelain',
    '-z',
    '--no-renames',
    '--untracked-files=all',
    '--',
    ...scanPaths
  ]).map((entry) => entry.slice(3))
}

/** The files a scanner's own walk reaches, each with a content key, or null where only a scan can tell. */
function listScannedFiles(root, { scanPaths, isWalked }) {
  const ignored = new Set(
    gitFields(root, [
      'ls-files',
      '-z',
      '--cached',
      '--ignored',
      '--exclude-standard',
      '--',
      ...scanPaths
    ])
  )
  const files = new Map()
  for (const entry of gitFields(root, ['ls-files', '-v', '-s', '-z', '--', ...scanPaths])) {
    const [, tag, mode, blob, file] = /^(\S) (\d+) ([0-9a-f]+) \d\t([^]*)$/.exec(entry)
    if (mode.startsWith('100') && isWalked(file) && !ignored.has(file)) {
      // Other tags (skip-worktree, assume-unchanged) hide what is on disk.
      const key = tag === 'H' ? hash('sha256', `${blob} ${file}`, 'base64url').slice(0, 24) : null
      files.set(file, key)
    }
  }
  for (const file of listUnindexedFiles(root, scanPaths)) {
    if (isWalked(file) && !ignored.has(file)) {
      files.set(file, null)
    }
  }
  for (const [file, key] of files) {
    if (key === null && !isRegularFile(path.join(root, file))) {
      files.delete(file)
    }
  }
  return files
}

/**
 * Each walked file's value, scanning only content the cache lacks. Git's index names a clean file's
 * content, so an unchanged tree is not read at all. `scan` must return a value for every path given.
 */
export function scanIndexedFiles(root, { cache, scanPaths, isWalked, scan }) {
  const files = listScannedFiles(root, { scanPaths, isWalked })
  const missing = [...files].filter(([, key]) => !key || !cache.get(key)).map(([file]) => file)
  const cacheable = missing.filter((file) => files.get(file))
  const stamps = new Map(cacheable.map((file) => [file, fileStamp(path.join(root, file))]))
  const found = missing.length > 0 ? scan(missing) : new Map()
  if (cacheable.length > 0) {
    // An edit or checkout during the scan means a file was not read at the content its key names.
    // Status on both sides of the index read, so an index-only reset cannot slip between them.
    const unindexed = new Set(listUnindexedFiles(root, scanPaths))
    const scanned = listScannedFiles(root, { scanPaths, isWalked })
    for (const file of cacheable) {
      if (
        !unindexed.has(file) &&
        scanned.get(file) === files.get(file) &&
        fileStamp(path.join(root, file)) === stamps.get(file)
      ) {
        cache.set(files.get(file), found.get(file))
      }
    }
    cache.save()
  }
  return new Map([...files].map(([file, key]) => [file, found.get(file) ?? cache.get(key)]))
}
