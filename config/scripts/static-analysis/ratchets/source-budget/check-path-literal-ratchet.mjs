import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parse } from 'jsonc-parser'
import {
  isProductTypeScriptPath,
  listTrackedFiles,
  listWorkingTreeFiles,
  readTrackedSources,
  readTrackedSourcesMatching,
  runStrictCheck
} from '../../ratchet-baseline/ratchet-baseline.mjs'

// Fail stale src/... references in CI/workflows/e2e before folder moves can orphan routes, gate manifests or workflow paths.
// Also covers docs/*.md pages named by src comments, which a doc removal orphans.

// `<file> <literal>` pairs that name no file of ours on purpose. One that is no longer needed fails too.
const NOT_OUR_FILES = new Map([
  [
    'config/scripts/performance/session-search/session-search-tool-heavy-corpus.ts src/main/ai-vault/session-transcript-reader.ts',
    'Sample text that the benchmark searches.'
  ],
  [
    'config/scripts/runtime-verification/desktop-transport/run-linux-lid-sleep-assertion-docker.mjs src/main/linux-lid-sleep-assertion.ts',
    'Where older commits keep the module; the script can compare with one.'
  ],
  [
    'tests/e2e/cross-version-wire/release-checkouts/release-module-locations.ts src/main/runtime/rpc/methods/index.ts',
    'Where older releases keep the method registry.'
  ],
  [
    'tests/e2e/cross-version-wire/release-checkouts/release-module-locations.ts src/renderer/src/runtime/remote-runtime-terminal-multiplexer.ts',
    'Where older releases keep the terminal multiplexer.'
  ],
  [
    'tests/e2e/terminal/performance/capture-opencode-tui-repro.mjs src/cli/cmd/tui/ui/spinner',
    'A path inside an OpenCode checkout.'
  ]
])
const SCAN_ROOTS = ['config', '.github', 'tests']
const SOURCE_ROOTS = 'main|renderer|shared|cli|preload|packages|types|wsl-guest'
// A whole file name. A longer name beside it, such as a leftover `x.ts.bak`, is another file.
const FILE_NAME = /\.(?:[cm]?[jt]sx?|json|css|html|node|wasm)$/
const RESOLVED_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '/index.ts']
// Generated timings; a stale row only skews shard balance and is rewritten by its generator.
const EXCLUDED_FILES = new Set(['config/scripts/ci/sharding/ci-shard-timings.json'])
const GATE_MANIFEST = 'config/reliability-gates.jsonc'
// Command strings in manifests and scripts name paths unquoted; in code only quoted literals count.
const UNQUOTED_ALLOWED = /\.(?:jsonc?|ya?ml|sh|ps1)$/
// Comments are prose, not references.
const SLASH_COMMENTED = /\.(?:m?js|cjs|ts|jsonc)$/
const HASH_COMMENT = /^\s*#.*$/gm
// File names and relative imports must resolve exactly, unless a glob follows (groups 1 and 3).
const QUOTED_LITERAL = new RegExp(
  `(?:['"\`]|:\\(glob\\))((?:\\.\\.?\\/)*)(src\\/(?:${SOURCE_ROOTS})\\/[\\w@\\-./]*)([*{]?)`,
  'g'
)
const ANY_LITERAL = new RegExp(
  `(?:['"\`\\s=]|:\\(glob\\)|^)((?:\\.\\.?\\/)*)(src\\/(?:${SOURCE_ROOTS})\\/[\\w@\\-./]*)([*{]?)`,
  'gm'
)

// Quoted paths are examples, not references.
const DOC_REFERENCE = /(?<![\w/.\-'"])docs\/[\w./-]+\.md\b/g

export function isScannedPath(rel) {
  return (
    /\.(?:m?js|cjs|ts|jsonc?|ya?ml|ps1|sh)$/.test(rel) &&
    !EXCLUDED_FILES.has(rel) &&
    // Unit tests and fixtures name fake paths on purpose; e2e specs import real ones.
    (/^tests\/e2e\/.*\.spec\.ts$/.test(rel) || !/\.(?:test|spec)\.|fixture|benchmark/.test(rel))
  )
}

// Split comments outside strings so quoted globs stay code; regexes remain code and can hide a path.
function splitSlashComments(text) {
  let out = ''
  const comments = []
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quote) {
      out += char
      if (char === '\\') {
        out += text[++i] ?? ''
      } else if (char === quote || (char === '\n' && quote !== '`')) {
        quote = null
      }
    } else if (char === '/' && text[i + 1] === '/') {
      const newline = text.indexOf('\n', i)
      const end = newline === -1 ? text.length : newline
      comments.push(text.slice(i, end))
      i = end - 1
    } else if (char === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2)
      const end = close === -1 ? text.length : close + 2
      comments.push(text.slice(i, end))
      i = end - 1
      out += ' '
    } else {
      if (char === "'" || char === '"' || char === '`') {
        quote = char
      }
      out += char
    }
  }
  return { code: out, comments }
}

export function stripSlashComments(text) {
  return splitSlashComments(text).code
}

/** docs/*.md pages that a source file's comments point at. */
function extractCommentDocReferences(text) {
  return new Set(splitSlashComments(text).comments.flatMap((c) => c.match(DOC_REFERENCE) ?? []))
}

// Mark file names and relative imports for exact resolution; trim trailing glob/sentence punctuation from other src/... literals.
export function extractPathLiterals(rel, text) {
  const pattern = UNQUOTED_ALLOWED.test(rel) ? ANY_LITERAL : QUOTED_LITERAL
  const code = SLASH_COMMENTED.test(rel)
    ? stripSlashComments(text)
    : text.replace(HASH_COMMENT, ' ')
  const literals = new Map()
  for (const [, parents, literal, glob] of code.matchAll(pattern)) {
    const key = literal.replace(/\.+$/, '')
    const exact = !glob && (FILE_NAME.test(key) || (parents.length > 0 && !key.endsWith('/')))
    // Any exact occurrence makes the literal exact: the strictest reading wins.
    literals.set(key, (literals.get(key) ?? false) || exact)
  }
  return [...literals].map(([literal, exact]) => ({ literal, exact }))
}

// Use only tracked paths so leftovers cannot change verdicts; exact literals require files/modules, others may name folders or file prefixes.
export function createPathResolver(trackedFiles) {
  const tracked = new Set(trackedFiles)
  const sorted = [...tracked].sort()
  const hasPrefix = (prefix) => {
    let low = 0
    let high = sorted.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (sorted[mid] < prefix) {
        low = mid + 1
      } else {
        high = mid
      }
    }
    return low < sorted.length && sorted[low].startsWith(prefix)
  }
  return (literal, exact = false) =>
    tracked.has(literal) ||
    (exact
      ? !FILE_NAME.test(literal) &&
        RESOLVED_EXTENSIONS.some((extension) => tracked.has(literal + extension))
      : hasPrefix(literal))
}

/** A gate's commands and test files; evidence prose and runs record what ran then. */
export function liveGateReferences(text) {
  return (parse(text).gates ?? [])
    .flatMap((gate) => [...(gate.commands ?? []), ...(gate.testFiles ?? [])])
    .join('\n')
}

/** Without files deleted on disk, so a reference to a moved file fails before the move is staged. */
function listPresentFiles(root, folder) {
  // Not a look at the disk: a sparse checkout also lacks files that nobody deleted.
  const deleted = new Set(listTrackedFiles(root, ['--deleted', '--', folder]))
  return listWorkingTreeFiles(root, [folder]).filter((file) => !deleted.has(file))
}

function collectMissingCommentDocs(root) {
  const docs = new Set(listPresentFiles(root, 'docs'))
  const sources = readTrackedSourcesMatching(root, ['src'], ['docs/'], isProductTypeScriptPath)
  return [...sources].flatMap(([rel, text]) =>
    [...extractCommentDocReferences(text)]
      .filter((doc) => !docs.has(doc))
      .map((doc) => `${rel} ${doc}`)
  )
}

export function collectUnresolvedPathLiterals(root = process.cwd()) {
  const resolves = createPathResolver(listPresentFiles(root, 'src'))
  const entries = collectMissingCommentDocs(root)
  for (const [rel, source] of readTrackedSources(root, SCAN_ROOTS, isScannedPath)) {
    const text = rel === GATE_MANIFEST ? liveGateReferences(source) : source
    for (const { literal, exact } of extractPathLiterals(rel, text)) {
      if (!resolves(literal, exact)) {
        entries.push(`${rel} ${literal}`)
      }
    }
  }
  return entries.sort()
}

export function main(root = process.cwd()) {
  const unresolved = collectUnresolvedPathLiterals(root)
  return runStrictCheck({
    name: 'path-literal',
    violations: [
      ...unresolved
        .filter((entry) => !NOT_OUR_FILES.has(entry))
        .map((entry) => `Names no file: ${entry}`),
      ...[...NOT_OUR_FILES.keys()]
        .filter((entry) => !unresolved.includes(entry))
        .map((entry) => `Exception no longer needed, remove it: ${entry}`)
    ],
    fix: [
      'A src/... path in CI config, a workflow or an e2e file names no file. Update it to the',
      "file's new path (a move or rename orphaned it), or drop it if the file is gone. A src comment",
      'naming a docs/*.md page that is gone should state the rule itself.'
    ]
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
