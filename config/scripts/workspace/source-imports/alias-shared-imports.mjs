#!/usr/bin/env node
// Rewrites relative imports of src/shared modules to `#shared/*`; JSON and assets stay relative.
// Usage: node config/scripts/workspace/source-imports/alias-shared-imports.mjs [--skip=<list>] <folder-or-file>...
// `<list>` names files to leave alone, one repo path per line (say, those open pull requests change).

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { listTrackedFiles } from '../../static-analysis/ratchet-baseline/ratchet-baseline.mjs'
import { findRelativeSharedImports, rewriteSharedImports } from './relative-shared-imports.mjs'

const SKIP = '--skip='
const args = process.argv.slice(2)
const targets = args.filter((arg) => !arg.startsWith(SKIP))
if (targets.length === 0) {
  throw new Error('Name the folders or files to rewrite.')
}
const skipped = new Set(
  args
    .filter((arg) => arg.startsWith(SKIP))
    .flatMap((arg) => readFileSync(arg.slice(SKIP.length), 'utf8').split(/\r?\n/))
)
let files = 0
let rewritten = 0
for (const file of listTrackedFiles(process.cwd(), targets)) {
  if (skipped.has(file) || !existsSync(file)) {
    continue
  }
  const contents = readFileSync(file, 'utf8')
  const imports = findRelativeSharedImports(file, contents, existsSync)
  if (imports.length > 0) {
    writeFileSync(file, rewriteSharedImports(contents, imports))
    files += 1
    rewritten += imports.length
  }
}
console.log(`Rewrote ${rewritten} imports in ${files} files. Run oxfmt on them next.`)
