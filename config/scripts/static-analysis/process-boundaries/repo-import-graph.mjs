import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { createWorkspaceSourceResolver } from '../../workspace/source-exports/workspace-source-exports.mjs'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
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

export function importScanKey(file, text) {
  // A single concatenated string copies every source while the graph still holds the originals.
  return createHash('sha256')
    .update(`${path.extname(file)}\0`)
    .update(text)
    .digest('base64url')
}

/**
 * Repo-relative file -> repo-relative files it imports, for `files` and everything they reach.
 * Bun's scanner reads plain static imports without bundling. Files it cannot answer exactly, or with a specifier
 * the resolver is unsure of, go to esbuild, which also reports unresolvable imports and syntax errors.
 * `onExternalImport(file, specifier, kind)` hears each import left out of the graph: packages, builtins, addons.
 * `sources` can supply the initial files as an ordered iterable of [file, text] pairs.
 * `onSource(file, text, key)` sees supplied or scanned text and its optional content key.
 */
export async function collectImportGraph(
  root,
  files,
  { sources, onExternalImport, onSource } = {}
) {
  if (typeof Bun === 'undefined') {
    // esbuild reads from disk, but callers also inspect the supplied sources for createRequire.
    if (sources && onSource) {
      for (const [file, text] of sources) {
        onSource(file, text)
      }
    }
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
  const scanImports = (file, text) => {
    if (!scans) {
      onSource?.(file, text)
      return scanStaticImports(file, text)
    }
    const key = importScanKey(file, text)
    onSource?.(file, text, key)
    let specifiers = scans.get(key)
    if (specifiers === undefined) {
      specifiers = scanStaticImports(file, text)
      scans.set(key, specifiers)
    }
    return specifiers
  }
  // Read snapshot entries in order. Keep only their scan results for the graph walk.
  const prepared = new Map()
  for (const [file, text] of sources ?? []) {
    if (usesRootConfig(file)) {
      prepared.set(file, scanImports(file, text))
    } else {
      onSource?.(file, text)
      prepared.set(file, null)
    }
  }
  const importsFor = (file) => {
    if (prepared.has(file)) {
      return prepared.get(file)
    }
    return usesRootConfig(file)
      ? scanImports(file, readFileSync(path.join(root, file), 'utf8'))
      : null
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
      const specifiers = importsFor(file)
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
