#!/usr/bin/env node
// Plain-Node runtime/CLI and all structured-chat lanes must remain Electron-free, including lanes not yet reachable.
// Reachability catches cross-file edges lint cannot; any electron importer fails (baseline is zero).
import { build } from 'esbuild'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'
import { collectImportGraph } from './main-blocking-import-graph.mjs'
import { isTestOnlyDirectoryName, isTestOnlySourcePath } from './test-only-source-path.mjs'
import { createWorkspaceSourceResolver } from '../../workspace/source-exports/workspace-source-exports.mjs'

// Resolve from module location: CI/editors may run outside root; cwd-relative paths previously caused ENOENT.
const ROOT = path.join(import.meta.dirname, '../../..', '..')

const ENTRY_POINTS = [
  path.join(ROOT, 'src', 'main', 'runtime', 'orca-runtime.ts'),
  path.join(ROOT, 'src', 'main', 'runtime', 'rpc', 'server', 'runtime-rpc.ts'),
  // orcad imports ipc/pty directly; checking only runtime entries once missed regressions in its larger graph.
  path.join(ROOT, 'src', 'main', 'orcad', 'main.ts'),
  // Why the CLI: it runs under ELECTRON_RUN_AS_NODE, and its tsconfig follows imports into src/main.
  path.join(ROOT, 'src', 'cli', 'index.ts')
]

// Whole lane directories cover new files automatically; only structured-chat files are plain-Node-safe inside runtime/.
export const STRUCTURED_CHAT_LANES = [
  { directory: ['src', 'main', 'backend'] },
  { directory: ['src', 'main', 'native-chat'] },
  { directory: ['src', 'main', 'claude'] },
  { directory: ['src', 'main', 'codex'] },
  { directory: ['src', 'shared'] },
  { directory: ['src', 'packages', 'process-host', 'src'] },
  {
    directory: ['src', 'main', 'runtime'],
    basename: /^(?:structured-|agent-session-)/
  },
  { directory: ['src', 'main', 'provider-process'] },
  { directory: ['src', 'main', 'acp'] },
  { directory: ['src', 'main', 'jsonl-rpc'] },
  { directory: ['src', 'main', 'pi'], basename: /^rpc-/ }
]

export function collectStructuredChatEntryPoints(root = ROOT) {
  return STRUCTURED_CHAT_LANES.flatMap((lane) => {
    const directory = path.join(root, ...lane.directory)
    if (!existsSync(directory)) {
      throw new Error(
        `[runtime-electron-ratchet] ${lane.directory.join('/')} is missing. If it moved, update STRUCTURED_CHAT_LANES; otherwise the gate would silently check nothing there.`
      )
    }
    return collectLaneFiles(directory, lane.basename)
  }).sort()
}

function collectLaneFiles(directory, basename) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      return isTestOnlyDirectoryName(entry.name) ? [] : collectLaneFiles(file, basename)
    }
    return entry.isFile() &&
      /\.[cm]?[jt]sx?$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts') &&
      !isTestOnlySourcePath(entry.name) &&
      (!basename || basename.test(entry.name))
      ? [file]
      : []
  })
}

export function defaultEntryPoints(root = ROOT) {
  return [...ENTRY_POINTS, ...collectStructuredChatEntryPoints(root)]
}

// Native addons and electron cannot be bundled; externalising them is what the
// relay build already does (config/scripts/remote-host-build/wsl-guest/build-wsl-guest.mjs).
const EXTERNAL = [
  'electron',
  'node-pty',
  '@parcel/watcher',
  'better-sqlite3',
  'keytar',
  'fsevents',
  'cpu-features'
]

// Externalize every .node: optional ssh2/cpu-features prebuilds may exist locally but not CI; only the import graph matters.
const externalNativeAddons = {
  name: 'external-native-addons',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /\.node$/ }, (args) => ({
      path: args.path,
      external: true
    }))
    // Vite non-JS ?asset queries (e.g. kernel-bridge.py?asset&asarUnpack) resolve to file path strings, never JS modules.
    pluginBuild.onResolve({ filter: /\?asset(?:&|$)/ }, (args) => {
      const target = args.path.slice(0, args.path.indexOf('?'))
      if (!/\.[cm]?[jt]sx?$/i.test(target)) {
        return { path: args.path, external: true }
      }
      return undefined
    })
  }
}

const isElectron = (specifier) => specifier === 'electron' || specifier.startsWith('electron/')

const NAMES_ELECTRON = /(['"`])electron(?:\/[^'"`]*)?\1/

/** esbuild's answer for the `files` that name electron, and for every package module reached from `imports`. */
async function collectBundledElectronImporters(files, imports) {
  const checkedFiles = new Set(files)
  const workspace = createWorkspaceSourceResolver(ROOT)
  const result = await build({
    stdin: {
      contents: [
        ...files.map((file, index) => `import * as f${index} from ${JSON.stringify(file)}`),
        ...imports.map((_, index) => `import * as p${index} from 'import:${index}'`)
      ].join('\n'),
      resolveDir: ROOT,
      loader: 'js',
      sourcefile: 'runtime-electron-ratchet-entry.js'
    },
    bundle: true,
    write: false,
    outdir: path.join(ROOT, 'runtime-electron-ratchet-metafile-only'),
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: EXTERNAL,
    metafile: true,
    absWorkingDir: ROOT,
    logLevel: 'silent',
    plugins: [
      {
        name: 'files-naming-electron',
        setup(pluginBuild) {
          // The import graph already followed their other imports.
          pluginBuild.onResolve({ filter: /.*/ }, ({ path: specifier, importer }) =>
            checkedFiles.has(importer) && !isElectron(specifier)
              ? { path: specifier, external: true }
              : undefined
          )
        }
      },
      externalNativeAddons,
      {
        name: 'runtime-package-imports',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^import:\d+$/ }, ({ path: id }) => ({
            path: id.slice('import:'.length),
            namespace: 'package-import'
          }))
          // Resolve from the importer's folder and by its kind: both can select another copy of a package.
          pluginBuild.onLoad({ filter: /.*/, namespace: 'package-import' }, ({ path: index }) => {
            const { importer, specifier, kind } = imports[Number(index)]
            const target = JSON.stringify(specifier)
            return {
              contents:
                kind === 'require-call'
                  ? `module.exports = require(${target})`
                  : `export * as loaded from ${target}`,
              loader: 'js',
              resolveDir: path.dirname(path.join(ROOT, importer))
            }
          })
          pluginBuild.onResolve({ filter: /^@orca\// }, ({ path: specifier }) => {
            const source = workspace.resolve(specifier)
            return source ? { path: source.path } : undefined
          })
        }
      }
    ]
  })
  return Object.entries(result.metafile.inputs)
    .filter(([, info]) => info.imports?.some((imported) => isElectron(imported.path)))
    .map(([file]) => path.relative(ROOT, path.resolve(ROOT, file)).split(path.sep).join('/'))
}

export async function collectElectronImporters(entryPoints) {
  const importers = new Set()
  const packageImports = new Map()
  const graph = await collectImportGraph(
    ROOT,
    entryPoints.map((entry) =>
      path.relative(ROOT, path.resolve(ROOT, entry)).split(path.sep).join('/')
    ),
    undefined,
    (importer, specifier, kind) => {
      // Subpaths (electron/main) are as unavailable under plain Node as the bare module.
      if (isElectron(specifier)) {
        importers.add(importer)
      } else if (!/^\.|\.node$|\?[\w&]+$/.test(specifier) && kind !== 'require-resolve') {
        // Only src/packages/* can hold its own copy of a package.
        const owner = /^src\/packages\/[^/]+/.exec(importer)?.[0] ?? ''
        packageImports.set(`${owner} ${kind} ${specifier}`, { importer, specifier, kind })
      }
    }
  )
  // Bun's scan skips imports only types use, and the graph omits require.resolve().
  const filesNamingElectron = [...graph.keys()]
    .map((file) => path.join(ROOT, file))
    .filter((file) => NAMES_ELECTRON.test(readFileSync(file, 'utf8')))
  for (const file of await collectBundledElectronImporters(filesNamingElectron, [
    ...packageImports.values()
  ])) {
    importers.add(file)
  }
  return [...importers].sort()
}

export async function main() {
  const current = await collectElectronImporters(defaultEntryPoints())
  if (current.length > 0) {
    console.error(
      `[runtime-electron-ratchet] ${current.length} module(s) reachable from the Orca runtime, the CLI or structured-chat code import electron:
${current.map((file) => `  + ${file}`).join('\n')}

The runtime and structured chat must run in orcad, the headless runtime, and the CLI runs on
plain Node; Electron is unavailable in both. That holds for structured-chat code the runtime
doesn't load yet, so renaming or moving the file is not a fix. Put the Electron facility behind a port in src/main/host/ and
depend on the port, or drop the import that pulls Electron in.`
    )
    return 1
  }
  console.log('[runtime-electron-ratchet] ok — nothing reachable imports electron.')
  return 0
}

// pathToFileURL handles Windows drive/backslash argv paths; a file:// template silently skipped the gate there.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main()
}
