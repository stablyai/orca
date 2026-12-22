import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, posix, resolve } from 'node:path'
import {
  IGNORED_UNIT_DIRECTORIES,
  UNIT_INCLUDE
} from '../../ci/unit-selection/dependency-graph/ci-unit-files.mjs'

const require = createRequire(new URL('../../vitest-sqlite-runtime-scan.mjs', import.meta.url))
export const UNIT_ROOT = resolve(import.meta.dirname, '../../../..')
const root = UNIT_ROOT
// Keyed by checkout, since worktrees can share one node_modules.
const CACHE_FILE = join(
  root,
  'node_modules',
  '.cache',
  `orca-vitest-sqlite-runtime-${createHash('sha256').update(root).digest('hex').slice(0, 16)}.json`
)
const REQUIRES_TEST_SUFFIX = UNIT_INCLUDE.every((pattern) => /\.test\.\w+$/.test(pattern))
const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/
const SQLITE_HARNESSES = new Set([
  'persistence-test-harness',
  'agent-session-record-store-test-harness',
  'structured-agent-session-rest-test-rig',
  'structured-agent-session-queued-message-rig.test-fixture',
  'journal-host-database-test-support',
  'terminal-topology-profile-fixture',
  'last-status.test-fixtures',
  'structured-agent-session-tab-authority.test-support',
  'teammate-tabs.test-support',
  // Opens the index read-only after the indexer closes; Bun's macOS SQLite refuses a WAL file then.
  'session-search-indexer-test-fixture',
  'session-search-index-test-fixture'
])
export const SQLITE_MODULES = [
  'src/main/sqlite/sync-database',
  'src/main/sqlite/row-cache/keyed-json-row-cache',
  'src/main/agent-hooks/server/agent-hook-server',
  'src/main/ai-vault-search/storage/session-search-schema',
  'src/main/ai-vault-search/storage/session-search-store',
  'src/main/persistence/profile-state/profile-state-sqlite-authority',
  'src/main/native-chat/agent-model-catalog/agent-model-catalog-persistence',
  'src/main/native-chat/agent-session-journal/database/journal-host-database',
  'src/main/runtime/orchestration/db',
  'src/main/runtime/orchestration/db/orchestration-db',
  'src/main/runtime/agent-session/installation/structured-agent-session-runtime',
  'src/main/runtime/agent-session/records/agent-session-record-store-slot'
]
const SQLITE_MODULE_PATHS = new Set(SQLITE_MODULES.map((module) => resolve(root, module)))
// A cheap superset of the parse below; a bare 'db' would match nearly every file.
const SQLITE_MODULE_NAMES = [
  ...SQLITE_HARNESSES,
  ...SQLITE_MODULES.map((module) => basename(module))
].filter((name) => name !== 'db')
const DB_MODULE_SPECIFIER = /\/db(?:\.[cm]?[jt]sx?)?['"]/

function namesSqliteModule(source) {
  return (
    SQLITE_MODULE_NAMES.some((name) => source.includes(name)) || DB_MODULE_SPECIFIER.test(source)
  )
}

/** Type-only names do not erase a default binding or an empty import's side effects. */
export function importsSqliteRuntime(file, source) {
  if (!namesSqliteModule(source)) {
    return false
  }
  // Only Bun runs discovery in Vitest. On Node the Rolldown AST increases peak memory.
  if (!process.versions.bun) {
    return importsSqliteWithTypeScript(file, source)
  }
  const parsed = require('rolldown/utils').parseSync(file, source)
  // Preserve TypeScript's recovery when a test is mid-edit.
  if (parsed.errors.length) {
    return importsSqliteWithTypeScript(file, source)
  }
  return parsed.program.body.some(
    (statement) =>
      statement.type === 'ImportDeclaration' &&
      statement.phase !== 'source' &&
      statement.importKind !== 'type' &&
      (statement.specifiers.length === 0 ||
        statement.specifiers.some((specifier) => specifier.importKind !== 'type')) &&
      isSqliteImport(file, statement.source.value)
  )
}

function isSqliteImport(file, name) {
  const specifier = name.replace(SOURCE_EXTENSION, '')
  return (
    SQLITE_HARNESSES.has(basename(specifier)) ||
    SQLITE_MODULE_PATHS.has(resolve(root, dirname(file), specifier))
  )
}

function importsSqliteWithTypeScript(file, source) {
  const ts = require('typescript-api')
  const module = ts.createSourceFile(file, source, ts.ScriptTarget.Latest)
  return module.statements.some((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      return false
    }
    const clause = statement.importClause
    const bindings = clause?.namedBindings
    if (
      clause?.isTypeOnly ||
      (!clause?.name &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((name) => name.isTypeOnly))
    ) {
      return false
    }
    return isSqliteImport(file, statement.moduleSpecifier.text)
  })
}

function readCache(version) {
  try {
    const cache = JSON.parse(readFileSync(CACHE_FILE, 'utf8'))
    return cache.version === version && cache.files && typeof cache.files === 'object'
      ? cache.files
      : {}
  } catch {
    return {}
  }
}

function walkFiles(directory, files) {
  let entries
  try {
    entries = readdirSync(resolve(root, directory), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const path = `${directory}/${entry.name}`
    if (entry.isSymbolicLink() && existsSync(resolve(root, `${path}/.`))) {
      // A trailing slash keeps a linked directory visible without matching any test pattern.
      files.push(`${path}/`)
    } else if (!entry.isDirectory()) {
      files.push(path)
    } else if (!IGNORED_UNIT_DIRECTORIES.includes(entry.name)) {
      walkFiles(path, files)
    }
  }
}

/** Every path below the UNIT_INCLUDE roots, dotfiles and linked directories included. */
export function walkUnitRoots() {
  const files = []
  for (const base of new Set(UNIT_INCLUDE.map((pattern) => pattern.split('/**')[0]))) {
    walkFiles(base, files)
  }
  return files
}

/** UNIT_INCLUDE files as repo-relative paths; a plain walk is several times faster than fs.globSync. */
export function listUnitTestFiles(files = walkUnitRoots()) {
  return files.filter(
    (file) =>
      (!REQUIRES_TEST_SUFFIX || /\.test\./i.test(file)) &&
      UNIT_INCLUDE.some((pattern) => posix.matchesGlob(file, pattern))
  )
}

// Classify direct SQLite/harness imports, only among `selected` when the run is limited to those.
export function findSqliteRuntimeTests({ files: selected } = {}) {
  // Reuse unchanged verdicts; full test-source scan costs about a second.
  const version = createHash('sha256')
    .update(readFileSync(import.meta.filename))
    .digest('hex')
  const cached = readCache(version)
  const scoped = selected !== undefined
  const files = {}
  let changed = false
  for (const path of selected ?? listUnitTestFiles()) {
    const { mtimeMs, size } = statSync(resolve(root, path))
    const entry = cached[path]
    if (
      Array.isArray(entry) &&
      entry[0] === mtimeMs &&
      entry[1] === size &&
      typeof entry[2] === 'boolean'
    ) {
      files[path] = entry
      continue
    }
    files[path] = [
      mtimeMs,
      size,
      importsSqliteRuntime(path, readFileSync(resolve(root, path), 'utf8'))
    ]
    changed = true
  }
  if (changed || (!scoped && Object.keys(cached).length !== Object.keys(files).length)) {
    try {
      mkdirSync(dirname(CACHE_FILE), { recursive: true })
      const temporary = `${CACHE_FILE}.${process.pid}`
      // Only a full scan knows which files were deleted; a scoped one keeps verdicts it skipped.
      const merged = scoped ? { ...cached, ...files } : files
      writeFileSync(temporary, JSON.stringify({ version, files: merged }))
      // Atomic whole-file rename prevents concurrent runs from exposing partial cache.
      renameSync(temporary, CACHE_FILE)
    } catch {
      // The cache only saves time; the verdicts above are already complete.
    }
  }
  return Object.keys(files)
    .filter((path) => files[path][2])
    .sort()
}
