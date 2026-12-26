import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import {
  AST_GREP_CONFIG,
  AST_GREP_SCAN_PATHS,
  resolveAstGrepBinary,
  scanAstGrep
} from './ast-grep-scan.mjs'

const RULES_DIRECTORY = 'config/ast-grep'
const PARSED_FILE = /\.[cm]?[jt]sx?$/
const HIDDEN_PATH = /(?:^|\/)\./
// One clone's worktrees sit on different commits, so keep room for several versions of the tree.
const MAX_ENTRIES = 200_000
// Past this many files one whole-tree scan is cheaper than path batches.
const MAX_BATCHED_FILES = 2_000
// Windows caps a command line near 32K characters.
const MAX_PATH_ARGUMENT_CHARS = 24_000

function gitFields(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024
  })
    .split('\0')
    .filter(Boolean)
}

/** Whatever, besides a file's own path and content, decides its matches. */
function scanSignature(root) {
  const rules = readdirSync(path.join(root, RULES_DIRECTORY), {
    recursive: true,
    withFileTypes: true
  })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
  const inputs = [
    path.join(path.dirname(resolveAstGrepBinary()), 'package.json'),
    path.join(root, AST_GREP_CONFIG),
    import.meta.filename,
    ...rules
  ]
  return hash(
    'sha256',
    JSON.stringify([
      process.platform,
      process.arch,
      inputs.map((file) => [path.relative(root, file), readFileSync(file, 'utf8')])
    ])
  )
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
function listUnindexedFiles(root) {
  return gitFields(root, [
    'status',
    '--porcelain',
    '-z',
    '--no-renames',
    '--untracked-files=all',
    '--',
    ...AST_GREP_SCAN_PATHS
  ]).map((entry) => entry.slice(3))
}

/** The files ast-grep's own walk reaches, each with a content key, or null where only a scan can tell. */
function listScannedFiles(root) {
  const isWalked = (file) => PARSED_FILE.test(file) && !HIDDEN_PATH.test(file)
  const ignored = new Set(
    gitFields(root, [
      'ls-files',
      '-z',
      '--cached',
      '--ignored',
      '--exclude-standard',
      '--',
      ...AST_GREP_SCAN_PATHS
    ])
  )
  const files = new Map()
  for (const entry of gitFields(root, [
    'ls-files',
    '-v',
    '-s',
    '-z',
    '--',
    ...AST_GREP_SCAN_PATHS
  ])) {
    const [, tag, mode, blob, file] = /^(\S) (\d+) ([0-9a-f]+) \d\t([^]*)$/.exec(entry)
    if (mode.startsWith('100') && isWalked(file) && !ignored.has(file)) {
      // Other tags (skip-worktree, assume-unchanged) hide what is on disk.
      const key = tag === 'H' ? hash('sha256', `${blob} ${file}`, 'base64url').slice(0, 24) : null
      files.set(file, key)
    }
  }
  for (const file of listUnindexedFiles(root)) {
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

function scanFiles(root, files) {
  if (files.length > MAX_BATCHED_FILES) {
    return scanAstGrep(root)
  }
  const matches = []
  let batch = []
  let length = 0
  const flush = () => {
    if (batch.length > 0) {
      matches.push(...scanAstGrep(root, { paths: batch }))
    }
    batch = []
    length = 0
  }
  for (const file of files) {
    if (length + file.length + 1 > MAX_PATH_ARGUMENT_CHARS) {
      flush()
    }
    batch.push(file)
    length += file.length + 1
  }
  flush()
  return matches
}

/** Every file's matches (rule and severity only), parsing just the files no worktree of this clone has scanned. */
export function scanTreeCached(root) {
  if (process.env.CI || process.env.ORCA_AST_GREP_CACHE === '0') {
    return scanAstGrep(root)
  }
  const cache = openCloneResultCache(root, {
    name: 'ast-grep-v1',
    disableVariable: 'ORCA_AST_GREP_CACHE',
    signature: () => scanSignature(root),
    maxEntries: MAX_ENTRIES
  })
  const files = listScannedFiles(root)
  const missing = [...files].filter(([, key]) => !key || !cache.get(key)).map(([file]) => file)
  const cacheable = missing.filter((file) => files.get(file))
  const stamps = new Map(cacheable.map((file) => [file, fileStamp(path.join(root, file))]))
  const found = new Map(missing.map((file) => [file, []]))
  for (const { file, ruleId, severity } of scanFiles(root, missing)) {
    found.get(file.split('\\').join('/'))?.push([ruleId, severity])
  }
  if (cacheable.length > 0) {
    // An edit or checkout during the scan means a file was not read at the content its key names.
    // Status on both sides of the index read, so an index-only reset cannot slip between them.
    const unindexed = new Set(listUnindexedFiles(root))
    const scanned = listScannedFiles(root)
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
  return [...files].flatMap(([file, key]) =>
    (found.get(file) ?? cache.get(key)).map(([ruleId, severity]) => ({ file, ruleId, severity }))
  )
}
