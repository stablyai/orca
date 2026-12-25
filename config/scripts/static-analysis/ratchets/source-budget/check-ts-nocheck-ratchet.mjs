import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  readTrackedSourcesMatching,
  runStrictCheck
} from '../../ratchet-baseline/ratchet-baseline.mjs'

// `@ts-nocheck` in a comment before the first statement disables type checking for the ENTIRE
// file, so no file may carry it.

// These two files legitimately contain the directive text as data (regex, fixtures),
// so scanning them would self-flag. The check does not police itself.
const SELF_FILES = new Set([
  'config/scripts/static-analysis/ratchets/source-budget/check-ts-nocheck-ratchet.mjs',
  'config/scripts/static-analysis/ratchets/source-budget/check-ts-nocheck-ratchet.test.mjs'
])

// True if `@ts-nocheck` appears in a comment before the first statement, matching the
// TypeScript rule. Limitation: only the leading run of blank lines / line comments /
// block comments at the top of the file is scanned, so a directive-looking string deeper
// in a block comment that itself starts at the top is still checked — but anything after
// real code (or inside a string literal, which never opens the leading comment run) is not.
export function hasTsNoCheck(sourceText) {
  let i = 0
  const n = sourceText.length
  while (i < n) {
    const rest = sourceText.slice(i)
    const blank = /^[ \t]*\r?\n/.exec(rest)
    if (blank) {
      i += blank[0].length
      continue
    }
    if (rest.startsWith('//')) {
      const end = sourceText.indexOf('\n', i)
      const line = end === -1 ? sourceText.slice(i) : sourceText.slice(i, end)
      if (/^\/\/\s*@ts-nocheck\b/.test(line)) {
        return true
      }
      i = end === -1 ? n : end + 1
      continue
    }
    if (rest.startsWith('/*')) {
      const end = sourceText.indexOf('*/', i + 2)
      const block = end === -1 ? sourceText.slice(i) : sourceText.slice(i, end + 2)
      if (/^\/\*\s*@ts-nocheck\b/.test(block)) {
        return true
      }
      i = end === -1 ? n : end + 2
      continue
    }
    break
  }
  return false
}

// Collect every currently tracked file that carries a `@ts-nocheck` header.
export function collectCurrentTsNoCheckFiles(root = process.cwd()) {
  const sources = readTrackedSourcesMatching(
    root,
    ['*.ts', '*.tsx', '*.mts', '*.cts'],
    ['@ts-nocheck'],
    (rel) => !SELF_FILES.has(rel)
  )
  return [...sources]
    .filter(([, src]) => hasTsNoCheck(src))
    .map(([rel]) => rel)
    .sort()
}

export function main(root = process.cwd()) {
  return runStrictCheck({
    name: 'ts-nocheck',
    violations: collectCurrentTsNoCheckFiles(root).map((rel) => `${rel}: @ts-nocheck header`),
    fix: [
      '`@ts-nocheck` disables ALL type checking for the whole file, not just one line.',
      'Fix the types instead of suppressing the whole file.'
    ]
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
