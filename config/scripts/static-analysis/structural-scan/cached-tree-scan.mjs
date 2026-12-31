import { hash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import {
  AST_GREP_CONFIG,
  AST_GREP_SCAN_PATHS,
  resolveAstGrepBinary,
  scanAstGrep
} from './ast-grep-scan.mjs'
import { scanIndexedFiles } from './indexed-file-scan.mjs'

const RULES_DIRECTORY = 'config/ast-grep'
const PARSED_FILE = /\.[cm]?[jt]sx?$/
const HIDDEN_PATH = /(?:^|\/)\./
// One clone's worktrees sit on different commits, so keep room for several versions of the tree.
const MAX_ENTRIES = 200_000
// Past this many files one whole-tree scan is cheaper than path batches.
const MAX_BATCHED_FILES = 2_000
// Windows caps a command line near 32K characters.
const MAX_PATH_ARGUMENT_CHARS = 24_000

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
    path.join(import.meta.dirname, 'indexed-file-scan.mjs'),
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
  const matches = scanIndexedFiles(root, {
    cache,
    scanPaths: AST_GREP_SCAN_PATHS,
    isWalked: (file) => PARSED_FILE.test(file) && !HIDDEN_PATH.test(file),
    scan: (missing) => {
      const found = new Map(missing.map((file) => [file, []]))
      for (const { file, ruleId, severity } of scanFiles(root, missing)) {
        found.get(file.split('\\').join('/'))?.push([ruleId, severity])
      }
      return found
    }
  })
  return [...matches].flatMap(([file, found]) =>
    found.map(([ruleId, severity]) => ({ file, ruleId, severity }))
  )
}
