import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { join, posix } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parse, parseAllDocuments } from 'yaml'
import {
  AST_GREP_CONFIG,
  AST_GREP_SCAN_PATHS,
  baseRuleId,
  scanAstGrep
} from '../../structural-scan/ast-grep-scan.mjs'
import { resolvePullRequestDiffBase } from '../../../git/pr-diff-base/git-pull-request-diff-base.mjs'
import {
  listTrackedFiles,
  parseCountBaseline,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'

// Count each flaky-test rule per file so fixing one pattern cannot pay for adding another.

const BASELINE_PATH = 'config/flaky-test-pattern-baseline.txt'
const RULE_FILTER = '^test-'
const FLAKY_RULE = new RegExp(RULE_FILTER)
// A change to any of these can move counts in files the change did not touch.
const FULL_SCAN_INPUTS = [
  BASELINE_PATH,
  AST_GREP_CONFIG,
  'config/ast-grep',
  'config/scripts/git/pr-diff-base',
  'config/scripts/static-analysis/ratchet-baseline',
  'config/scripts/static-analysis/ratchets/test-quality',
  'config/scripts/static-analysis/structural-scan'
]
// Windows caps a command line near 32K characters; past this, scan the whole tree.
const MAX_PATH_ARGUMENT_CHARS = 24_000
// Concurrent agents share a host; ast-grep otherwise takes every core.
const LOCAL_SCAN_THREADS = Math.min(4, availableParallelism())
const HEADER = [
  '# Flaky-test pattern findings per rule and file (config/ast-grep/rules/flaky-tests).',
  '# This is a RATCHET: counts may only go DOWN. Run `pnpm lint:ast-grep:flaky-tests` to list them.',
  '# Prune after a fix: pnpm check:flaky-test-pattern-ratchet --prune'
]

export function countFindings(matches, isTracked = () => true) {
  const counts = new Map()
  for (const match of matches) {
    const file = match.file.split('\\').join('/')
    if (!isTracked(file)) {
      continue
    }
    const key = `${baseRuleId(match.ruleId)}:${file}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/** Globs covering every `test-*` rule's `files`; null when one is unscoped or cannot be a `--globs` value. */
function flakyRuleGlobs(root) {
  const { ruleDirs } = parse(readFileSync(join(root, AST_GREP_CONFIG), 'utf8'))
  const globs = new Set()
  for (const ruleDir of ruleDirs) {
    const directory = join(root, posix.dirname(AST_GREP_CONFIG), ruleDir)
    const names = readdirSync(directory, { recursive: true }).map(String)
    for (const name of names.filter((file) => /\.ya?ml$/.test(file))) {
      for (const document of parseAllDocuments(readFileSync(join(directory, name), 'utf8'))) {
        const rule = document.toJS()
        if (!FLAKY_RULE.test(rule?.id)) {
          continue
        }
        // `--globs` anchors a pattern with a slash, so only `**/` means the same in both places.
        if (!rule.files?.length || !rule.files.every((glob) => glob?.startsWith?.('**/'))) {
          return null
        }
        rule.files.forEach((glob) => globs.add(glob))
      }
    }
  }
  return globs.size > 0 ? [...globs] : null
}

/** Tracked files ast-grep's own walk reaches; `--globs` and explicit paths bypass its ignore rules. */
function listWalkedFiles(root, pathspecs) {
  const ignored = new Set(
    listTrackedFiles(root, ['--cached', '--ignored', '--exclude-standard', '--', ...pathspecs])
  )
  return new Set(
    listTrackedFiles(root, ['--', ...pathspecs]).filter(
      (file) => !ignored.has(file) && !/(?:^|\/)\./.test(file)
    )
  )
}

/** `matches` may come from an unfiltered scan another gate shares; only `test-*` rules count. */
export function collectFlakyTestPatternCounts(root = process.cwd(), matches = undefined) {
  if (matches) {
    // Tracked files only, so untracked scratch never changes the baseline.
    const tracked = new Set(listTrackedFiles(root, []))
    return countFindings(
      matches.filter((match) => FLAKY_RULE.test(match.ruleId)),
      (file) => tracked.has(file)
    )
  }
  const found = scanAstGrep(root, {
    filter: RULE_FILTER,
    globs: flakyRuleGlobs(root) ?? [],
    threads: process.env.CI ? undefined : LOCAL_SCAN_THREADS
  })
  const walked = listWalkedFiles(root, AST_GREP_SCAN_PATHS)
  return countFindings(found, (file) => walked.has(file))
}

function isRegularFile(path) {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

/** Fresh counts for changed files over the baseline's own rows; null when only a full scan will do. */
function collectChangedFileCounts(root, change) {
  if (process.env.CI || !change || changesFullScanInput(root, change)) {
    return null
  }
  const globs = flakyRuleGlobs(root) ?? ['**']
  const candidates = [...change.files.keys()].filter(
    (file) =>
      AST_GREP_SCAN_PATHS.some((directory) => file.startsWith(`${directory}/`)) &&
      globs.some((glob) => posix.matchesGlob(file, glob)) &&
      isRegularFile(join(root, file))
  )
  if (candidates.reduce((total, file) => total + file.length + 1, 0) > MAX_PATH_ARGUMENT_CHARS) {
    return null
  }
  const walked =
    candidates.length > 0
      ? listWalkedFiles(
          root,
          candidates.map((file) => `:(literal)${file}`)
        )
      : new Set()
  const paths = candidates.filter((file) => walked.has(file))
  // With no path argument ast-grep would scan the whole directory.
  const found =
    paths.length > 0
      ? scanAstGrep(root, { filter: RULE_FILTER, paths, threads: LOCAL_SCAN_THREADS })
      : []
  const baseline = parseCountBaseline(readFileSync(join(root, BASELINE_PATH), 'utf8'))
  return new Map([
    ...[...baseline].filter(([key]) => !change.files.has(keyFile(key))),
    ...countFindings(found)
  ])
}

function astGrepVersion(packageJson) {
  return JSON.parse(packageJson).devDependencies?.['@ast-grep/cli']
}

function changesFullScanInput(root, { base, files }) {
  const isInput = (file) =>
    FULL_SCAN_INPUTS.some((input) => file === input || file.startsWith(`${input}/`))
  // `git diff` omits untracked files, but ast-grep already loads an untracked rule.
  if (
    [...files.keys()].some(isInput) ||
    listTrackedFiles(root, ['--others', '--exclude-standard', '--', ...FULL_SCAN_INPUTS]).length > 0
  ) {
    return true
  }
  if (!files.has('package.json')) {
    return false
  }
  try {
    const previous = git(root, ['show', `${base}:package.json`])
    const current = readFileSync(join(root, 'package.json'), 'utf8')
    return astGrepVersion(previous) !== astGrepVersion(current)
  } catch {
    return true
  }
}

function git(root, args, options = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    // A sync-sized diff (thousands of renames) overflows the 1 MB default with ENOBUFS.
    maxBuffer: 256 * 1024 * 1024,
    ...options
  })
}

// Loaded on demand: most changes never need a parse.
let typescript
function loadTypeScript() {
  return (typescript ??= createRequire(import.meta.url)('typescript-api'))
}

function maskStaticImportPaths(file, bytes) {
  const ts = loadTypeScript()
  const text = bytes.toString('utf8')
  if (!Buffer.from(text).equals(bytes)) {
    return null
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (source.parseDiagnostics.length > 0) {
    return null
  }
  let masked = ''
  let offset = 0
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const specifier = statement.moduleSpecifier
      masked += `${text.slice(offset, specifier.getStart(source) + 1)}<import-path>`
      offset = specifier.end - 1
    }
  }
  return masked + text.slice(offset)
}

function changesOnlyStaticImportPaths(root, base, file) {
  if (!/\.[cm]?[jt]sx?$/.test(file)) {
    return false
  }
  try {
    const current = readFileSync(join(root, file))
    const previous = git(root, ['show', `${base}:${file}`], { encoding: 'buffer' })
    const maskedPrevious = maskStaticImportPaths(file, previous)
    return maskedPrevious !== null && maskedPrevious === maskStaticImportPaths(file, current)
  } catch {
    return false
  }
}

// Scope enforcement to changed files so unrelated merges cannot invalidate every PR's baseline.
function resolveChange(root) {
  if (process.env.ORCA_FLAKY_TEST_RATCHET_ALL === '1') {
    return null
  }
  let base
  try {
    const requested = process.env.ORCA_CODE_QUALITY_BASE || 'origin/main'
    const mergeBase = git(root, ['merge-base', 'HEAD', requested]).trim()
    base = resolvePullRequestDiffBase(root, mergeBase)
  } catch {
    try {
      base = resolvePullRequestDiffBase(root, undefined)
    } catch {
      return null
    }
  }
  if (!base) {
    return null
  }
  const entries = git(root, ['diff', '--name-status', '--no-renames', '-z', base]).split('\0')
  const files = new Map()
  for (let index = 0; index + 1 < entries.length; index += 2) {
    files.set(entries[index + 1], entries[index])
  }
  return { base, files }
}

function keyFile(key) {
  return key.slice(key.indexOf(':') + 1)
}

// Parses a file only when one of its rows is compared, since few changed files have one.
function changedFileScope(root, change) {
  if (!change) {
    return undefined
  }
  const { base, files } = change
  const inScope = new Map()
  return (key) => {
    const file = keyFile(key)
    if (!files.has(file)) {
      return false
    }
    if (!inScope.has(file)) {
      inScope.set(file, files.get(file) !== 'M' || !changesOnlyStaticImportPaths(root, base, file))
    }
    return inScope.get(file)
  }
}

export function main(root = process.cwd(), arg = undefined, matches = undefined) {
  // Pruning rewrites the whole baseline, so it needs every file's count.
  const change = arg === '--prune' ? null : resolveChange(root)
  return runCountRatchet(
    {
      name: 'flaky-test-pattern',
      baselinePath: BASELINE_PATH,
      header: HEADER,
      collect: (dir) =>
        (matches ? null : collectChangedFileCounts(dir, change)) ??
        collectFlakyTestPatternCounts(dir, matches),
      scope: (dir) => changedFileScope(dir, change),
      unit: 'flaky-test finding(s)',
      fix: [
        'Wait on the condition (expect.poll, vi.waitFor, locator assertions) instead of sleeping or',
        'polling, use fake timers or fixed timestamps instead of the wall clock, put',
        '`// quarantine: #<issue> <reason>` above a skip, a reason comment above a timeout bump, and',
        'compare file bytes with a length check plus `expect(actual.equals(expected)).toBe(true)`.',
        'A deliberate exception takes `// ast-grep-ignore: <rule-id> -- <reason>` above the line.'
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
