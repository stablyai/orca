import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import ts from 'typescript-api'
import { createWorkspaceSourceResolver } from '../../workspace/source-exports/workspace-source-exports.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import {
  listWorkingTreeFiles,
  readTrackedSourcesConcurrently
} from '../ratchet-baseline/ratchet-baseline.mjs'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import { unwrap } from '../module-requests/static-module-specifiers.mjs'
import {
  isMainBlockingSource,
  MAIN_BLOCKING_WORKER_ENTRIES
} from './main-blocking-source-paths.mjs'
import { createRepoSourceResolver } from './repo-source-resolver.mjs'
import { scanStaticImports } from './source-import-scan.mjs'

const EXTERNAL = [
  'electron',
  'node-pty',
  '@parcel/watcher',
  'better-sqlite3',
  'keytar',
  'fsevents',
  'cpu-features'
]
const EVENT_LOOP_SOURCE_ROOTS = ['src/main', 'src/shared', 'src/preload']

const externalNativeAddons = {
  name: 'external-native-addons',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /\.node$|\?[\w&]+$/ }, (args) => ({
      path: args.path,
      external: true
    }))
  }
}

const KNOWN_TARGET = 'main-blocking-known-target'
// esbuild retains the original specifier on every edge, so all known files can share one CommonJS module.
const STUB = { path: 'stub', namespace: KNOWN_TARGET }
const ENTRY_NAME = 'main-blocking-import-graph-entry.js'

/** Edges of `files` from a real esbuild bundle. `resolveKnown` answers keep it from loading files beyond `files`. */
async function collectEsbuildImportGraph(
  root,
  files,
  resolveKnown = undefined,
  onExternalImport = undefined
) {
  const workspace = createWorkspaceSourceResolver(root)
  const relative = (file) => path.relative(root, path.resolve(root, file)).split(path.sep).join('/')
  const sourceFiles = {
    name: 'main-blocking-source-files',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /.*/ }, (args) => {
        const { path: specifier, importer, kind } = args
        // From the entry: read the file's imports but keep its code out of the unused bundle.
        if (!path.isAbsolute(importer)) {
          return { path: specifier, sideEffects: false }
        }
        // esbuild never follows require.resolve(), and checks import attributes against the loaded file.
        if (kind === 'require-resolve' || Object.keys(args.with ?? {}).length > 0) {
          return undefined
        }
        const target = resolveKnown(relative(importer), specifier)
        if (target === undefined) {
          return undefined
        }
        return target === null ? { path: specifier, external: true } : STUB
      })
      // Not external: esbuild lists even unused imports of external files. CommonJS accepts any imported name.
      pluginBuild.onLoad({ filter: /.*/, namespace: KNOWN_TARGET }, () => ({
        contents: 'module.exports = {}',
        loader: 'js'
      }))
    }
  }
  const result = await build({
    stdin: {
      contents: files
        .map(
          (file, index) => `import * as m${index} from ${JSON.stringify(path.resolve(root, file))}`
        )
        .join('\n'),
      resolveDir: root,
      // As TypeScript, esbuild would drop these unused imports without reading the files.
      loader: 'js',
      sourcefile: ENTRY_NAME
    },
    bundle: true,
    write: false,
    outdir: path.join(root, 'main-blocking-import-graph-metafile-only'),
    platform: 'node',
    target: 'node20',
    format: 'esm',
    external: EXTERNAL,
    packages: 'external',
    metafile: true,
    absWorkingDir: root,
    logLevel: 'silent',
    plugins: [
      ...(resolveKnown ? [sourceFiles] : []),
      externalNativeAddons,
      {
        name: 'main-blocking-workspace-sources',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^@orca\// }, ({ path: specifier }) => {
            const source = workspace.resolve(specifier)
            return source ? { path: source.path } : undefined
          })
        }
      }
    ]
  })
  const graph = new Map()
  const stubPath = `${STUB.namespace}:${STUB.path}`
  for (const [file, info] of Object.entries(result.metafile.inputs)) {
    if (file === ENTRY_NAME || file === stubPath) {
      continue
    }
    const importer = relative(file)
    const targets = []
    for (const edge of info.imports ?? []) {
      if (!edge.external && edge.path === stubPath) {
        const target = edge.original && resolveKnown(importer, edge.original)
        if (!target) {
          throw new Error(`main-blocking-import-graph: missing import target in ${importer}`)
        }
        targets.push(target)
      } else if (!edge.external) {
        targets.push(relative(edge.path))
      } else if (edge.path !== '<runtime>') {
        // `<runtime>` is esbuild's own helper code.
        onExternalImport?.(importer, edge.path, edge.kind)
      }
    }
    graph.set(importer, targets)
  }
  const unread = files.filter((file) => !graph.has(file))
  if (unread.length > 0) {
    throw new Error(`main-blocking-import-graph: esbuild did not read ${unread.join(', ')}`)
  }
  return graph
}

/**
 * Repo-relative file -> repo-relative files it imports, for `files` and everything they reach.
 * Bun's scanner reads plain static imports without bundling. Files it cannot answer exactly, or with a specifier
 * the resolver is unsure of, go to esbuild, which also reports unresolvable imports and syntax errors.
 * `onExternalImport(file, specifier, kind)` hears each import left out of the graph: packages, builtins, addons.
 * `onSource(file, text)` sees sources read by the scanner, excluding files read only by esbuild.
 */
export async function collectImportGraph(
  root,
  files,
  { sources, onExternalImport, onSource } = {}
) {
  if (typeof Bun === 'undefined') {
    return collectEsbuildImportGraph(root, files, undefined, onExternalImport)
  }
  const { preload, resolve, usesRootConfig } = createRepoSourceResolver(root)
  await preload(files)
  const scans = process.env.CI
    ? null
    : openCloneResultCache(root, {
        name: 'static-import-scans',
        disableVariable: 'ORCA_IMPORT_SCAN_CACHE',
        signature: () =>
          analysisSignature(path.join(import.meta.dirname, 'source-import-scan.mjs'), []),
        maxEntries: 60_000
      })
  const scanImports = (file) => {
    const text = sources?.get(file) ?? readFileSync(path.join(root, file), 'utf8')
    onSource?.(file, text)
    if (!scans) {
      return scanStaticImports(file, text)
    }
    // A single concatenated string copies every source while the graph still holds the originals.
    const key = createHash('sha256')
      .update(`${path.extname(file)}\0`)
      .update(text)
      .digest('base64url')
    let specifiers = scans.get(key)
    if (specifiers === undefined) {
      specifiers = scanStaticImports(file, text)
      scans.set(key, specifiers)
    }
    return specifiers
  }
  const graph = new Map()
  const seen = new Set(files)
  const pending = [...seen]
  const follow = (targets) => {
    for (const target of targets) {
      if (!seen.has(target)) {
        seen.add(target)
        pending.push(target)
      }
    }
  }
  while (pending.length > 0) {
    const uncertain = []
    while (pending.length > 0) {
      const file = pending.pop()
      const specifiers = usesRootConfig(file) ? scanImports(file) : null
      const targets = specifiers?.map((specifier) => resolve(file, specifier))
      if (!targets || targets.includes(undefined)) {
        uncertain.push(file)
        continue
      }
      if (onExternalImport) {
        for (const [index, target] of targets.entries()) {
          if (target === null) {
            onExternalImport(file, specifiers[index], 'import-statement')
          }
        }
      }
      graph.set(
        file,
        targets.filter((target) => target !== null)
      )
      follow(graph.get(file))
    }
    if (uncertain.length > 0) {
      for (const [file, targets] of await collectEsbuildImportGraph(
        root,
        uncertain,
        resolve,
        onExternalImport
      )) {
        seen.add(file)
        graph.set(file, targets)
        follow(targets)
      }
    }
  }
  scans?.save()
  return graph
}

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

/** Event-loop sources under `pathspecs`: main-blocking sources minus worker-only modules. */
export async function readEventLoopSources(root, pathspecs = EVENT_LOOP_SOURCE_ROOTS) {
  const sources = await readTrackedSourcesConcurrently(
    root,
    EVENT_LOOP_SOURCE_ROOTS,
    isMainBlockingSource
  )
  // Worker entries themselves are not main-blocking sources, but the graph must start from them.
  const entries = new Set(listWorkingTreeFiles(root, Object.keys(MAIN_BLOCKING_WORKER_ENTRIES)))
  const graph = await collectImportGraph(root, [...sources.keys(), ...entries], { sources })
  for (const [file, contents] of sources) {
    if (contents.includes('createRequire')) {
      graph.set(file, [
        ...(graph.get(file) ?? []),
        ...createRequireTargets(file, contents, sources)
      ])
    }
  }
  const workerOnly = workerOnlyFiles(graph, [...sources.keys()], eventLoopEntryFiles(root))
  const inPathspecs = (file) =>
    pathspecs.some((spec) => file === spec || file.startsWith(`${spec}/`))
  return new Map([...sources].filter(([file]) => inPathspecs(file) && !workerOnly.has(file)))
}
