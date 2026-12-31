import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript-api'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import {
  listWorkingTreeFiles,
  readTrackedSourcesConcurrently
} from '../ratchet-baseline/ratchet-baseline.mjs'
import { openTreeSnapshot } from '../tree-snapshot/tree-snapshot.mjs'
import { unwrap } from '../module-requests/static-module-specifiers.mjs'
import {
  isMainBlockingSource,
  MAIN_BLOCKING_WORKER_ENTRIES
} from './main-blocking-source-paths.mjs'
import { collectImportGraph, importScanKey } from './repo-import-graph.mjs'

const EVENT_LOOP_SOURCE_ROOTS = ['src/main', 'src/shared', 'src/preload']

// esbuild does not follow `createRequire(...)('./x')`; without the edge a main-loaded module could look worker-only.
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs']

function createRequireTargets(file, contents, sources) {
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true)
  const loaders = new Set()
  const targets = []
  const isCreateRequire = (node) =>
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'createRequire'
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isCreateRequire(node.initializer)
    ) {
      loaders.add(node.name.text)
    }
    if (
      ts.isCallExpression(node) &&
      (isCreateRequire(node.expression) ||
        (ts.isIdentifier(node.expression) && loaders.has(node.expression.text))) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      const base = sourceImportPath(file, node.arguments[0].text)
      const resolved =
        base !== null &&
        [
          base,
          ...RESOLVE_EXTENSIONS.map((ext) => `${base}${ext}`),
          ...RESOLVE_EXTENSIONS.map((ext) => `${base}/index${ext}`)
        ].find((candidate) => sources.has(candidate))
      if (resolved) {
        targets.push(resolved)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return targets
}

/** Electron main, CLI, orcad and preload entries: guarded even when a worker happens to import one. */
export function eventLoopEntryFiles(root) {
  // Fixtures lack build config; a renamed main entry must not disable root validation in the real repo.
  const realRepo =
    listWorkingTreeFiles(root, ['config/build-plugins/main-build-entry-points.ts']).length > 0
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), 'utf8')
    } catch {
      return ''
    }
  }
  const builtSource = read('config/build-plugins/main-build-entry-points.ts')
  const built = [...builtSource.matchAll(/resolve\(\s*(['"])([^'"]+)\1\s*\)/g)].map(
    (match) => match[2]
  )
  const cliSource = ts.createSourceFile(
    'cli-main-entry-names.ts',
    read('config/build-plugins/cli-main-entry-names.ts'),
    ts.ScriptTarget.Latest,
    true
  )
  const cliList = unwrap(
    cliSource.statements
      .filter(ts.isVariableStatement)
      .flatMap((statement) => [...statement.declarationList.declarations])
      .find(
        (declaration) =>
          ts.isIdentifier(declaration.name) && declaration.name.text === 'CLI_MAIN_ENTRY_NAMES'
      )?.initializer
  )
  const validCli =
    cliSource.parseDiagnostics.length === 0 &&
    cliList &&
    ts.isArrayLiteralExpression(cliList) &&
    cliList.elements.every(ts.isStringLiteral)
  const cli = validCli ? cliList.elements.map((element) => `src/main/${element.text}.ts`) : []
  const preload = listWorkingTreeFiles(root, ['src/preload']).filter(
    (file) =>
      file.split('/').length === 3 &&
      isMainBlockingSource(file) &&
      existsSync(path.join(root, file))
  )
  const entries = [...built, ...cli, 'src/main/index.ts', 'src/main/orcad/main.ts', ...preload]
  if (realRepo) {
    const listed = new Set(listWorkingTreeFiles(root, entries))
    const missing = entries.filter(
      (file) => !listed.has(file) || !existsSync(path.join(root, file))
    )
    // Every non-template resolve() in the entry list must be a literal we read, or a root went missing.
    const resolveCalls = (builtSource.match(/resolve\(\s*(?!`)/g) ?? []).length
    if (
      !built.includes('src/main/index.ts') ||
      built.length !== resolveCalls ||
      !validCli ||
      cli.length === 0 ||
      missing.length > 0
    ) {
      throw new Error(
        `main-blocking-import-graph: cannot read the event-loop entries from config/build-plugins (main ${built.length}, CLI ${cli.length}, missing: ${missing.join(', ') || 'none'}); update eventLoopEntryFiles`
      )
    }
  }
  return entries.filter((file) => !Object.hasOwn(MAIN_BLOCKING_WORKER_ENTRIES, file))
}

/** Files imported only beneath worker/utility entries; anything an event-loop file or entry imports stays guarded. */
export function workerOnlyFiles(graph, files, eventLoopEntries = []) {
  const entries = new Set(Object.keys(MAIN_BLOCKING_WORKER_ENTRIES))
  const underWorker = new Set()
  const walk = (start, seen) => {
    const stack = [start]
    while (stack.length > 0) {
      const file = stack.pop()
      if (seen.has(file)) {
        continue
      }
      seen.add(file)
      stack.push(...(graph.get(file) ?? []))
    }
  }
  for (const entry of entries) {
    walk(entry, underWorker)
  }
  const guarded = new Set()
  for (const entry of eventLoopEntries) {
    walk(entry, guarded)
  }
  for (const file of files) {
    if (!underWorker.has(file)) {
      walk(file, guarded)
    }
  }
  return new Set(files.filter((file) => underWorker.has(file) && !guarded.has(file)))
}

async function graphInputs(root) {
  const snapshot = openTreeSnapshot(root)
  let sources
  if (snapshot) {
    const files = new Set(
      listWorkingTreeFiles(root, EVENT_LOOP_SOURCE_ROOTS).filter(isMainBlockingSource)
    )
    if (files.values().every(snapshot.has)) {
      return { files, entries: snapshot.entries }
    }
    // Keep a single view even when a new source isn't in the snapshot.
    sources = snapshot.read(files)
  } else {
    sources = await readTrackedSourcesConcurrently(
      root,
      EVENT_LOOP_SOURCE_ROOTS,
      isMainBlockingSource
    )
  }
  return {
    files: new Set(sources.keys()),
    *entries(paths) {
      for (const file of paths) {
        yield [file, sources.get(file)]
      }
    }
  }
}

/** Repeatable event-loop inputs, so a cached count needs no full source map. */
export async function eventLoopInputs(root, pathspecs = EVENT_LOOP_SOURCE_ROOTS) {
  const { files, entries } = await graphInputs(root)
  // Worker entries themselves are not main-blocking sources, but the graph must start from them.
  const workers = new Set(listWorkingTreeFiles(root, Object.keys(MAIN_BLOCKING_WORKER_ENTRIES)))
  const keys = new Map()
  const requires = new Map()
  const graph = await collectImportGraph(root, [...files, ...workers], {
    sources: entries(files),
    onSource(file, text, key) {
      if (!files.has(file)) {
        return
      }
      if (key) {
        keys.set(file, key)
      }
      if (text.includes('createRequire')) {
        requires.set(file, text)
      }
    }
  })
  for (const [file, contents] of requires) {
    graph.set(file, [...(graph.get(file) ?? []), ...createRequireTargets(file, contents, files)])
  }
  const workerOnly = workerOnlyFiles(graph, [...files], eventLoopEntryFiles(root))
  const inPathspecs = (file) =>
    pathspecs.some((spec) => file === spec || file.startsWith(`${spec}/`))
  const guarded = [...files].filter((file) => inPathspecs(file) && !workerOnly.has(file))
  return {
    read: () => new Map(entries(guarded)),
    *fingerprints() {
      // The scanner can skip files with their own tsconfig, or be disabled entirely.
      const missing = guarded.filter((file) => !keys.has(file))
      if (missing.length) {
        for (const [file, text] of entries(missing)) {
          keys.set(file, importScanKey(file, text))
        }
      }
      for (const file of guarded) {
        yield [file, keys.get(file)]
      }
    }
  }
}

export async function readEventLoopSources(root, pathspecs) {
  return (await eventLoopInputs(root, pathspecs)).read()
}
