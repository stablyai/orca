import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
import {
  buildOrcadEntry,
  buildOrcadCli,
  buildOrcadLauncher,
  ORCAD_SERVER_BUILD_TARGET,
  ORCAD_BUNDLE_PLUGINS,
  ORCAD_EXTERNAL_MODULES,
  ORCAD_CHILD_ENTRY_POINTS,
  ORCAD_COMMONJS_MODULE_OPTIONS
} from './orcad-entry-build.mjs'
import {
  ORCAD_CLI_ENTRY_FILENAME,
  ORCAD_CLI_MAIN_FILENAME,
  ORCAD_CLI_PACKAGE_FILENAME,
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { resolveBuildSourceCommit } from '../../build-identity/build-source-commit.mjs'

const ROOT = join(import.meta.dirname, '../../..', '..')

function buildForkedChildren(outdir) {
  return build({
    ...ORCAD_COMMONJS_MODULE_OPTIONS,
    // The runtime resolves each child by basename beside orcad.js.
    entryPoints: Object.values(ORCAD_CHILD_ENTRY_POINTS).map((entry) => join(ROOT, entry)),
    entryNames: '[name]',
    bundle: true,
    platform: 'node',
    target: ORCAD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outdir,
    external: ORCAD_EXTERNAL_MODULES,
    plugins: ORCAD_BUNDLE_PLUGINS,
    metafile: true,
    minify: true,
    sourcemap: false,
    define: {
      ...ORCAD_COMMONJS_MODULE_OPTIONS.define,
      'process.env.NODE_ENV': '"production"'
    },
    logLevel: 'error'
  })
}

// Check metafile original specifiers, not resolved paths, to catch bundled Electron; inspect children too or daemon fork silently fails.
function collectImporters(metafiles, matches) {
  const importers = new Set()
  for (const metafile of metafiles) {
    for (const [file, info] of Object.entries(metafile.inputs)) {
      for (const imported of info.imports ?? []) {
        if (matches(imported.original ?? imported.path)) {
          importers.add(file)
        }
      }
    }
  }
  return importers
}

export async function buildOrcadNodeJavaScript(outDir) {
  const children = await buildForkedChildren(outDir)
  const result = await buildOrcadEntry(join(outDir, ORCAD_SERVER_ENTRY_FILENAME))
  const cliResult = await buildOrcadCli(join(outDir, ORCAD_CLI_ENTRY_FILENAME))
  const { version: cliVersion } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  // Why commit: the stamp keys one serve-supervisor snapshot per build.
  const cliPackage = {
    type: 'commonjs',
    private: true,
    version: cliVersion,
    commit: resolveBuildSourceCommit(),
    cliMainSha256: createHash('sha256')
      .update(readFileSync(join(outDir, ORCAD_CLI_MAIN_FILENAME)))
      .digest('hex')
  }
  writeFileSync(join(outDir, ORCAD_CLI_PACKAGE_FILENAME), `${JSON.stringify(cliPackage)}\n`)
  const launcherResult = await buildOrcadLauncher(join(outDir, ORCAD_LAUNCHER_FILENAME))

  const output = Object.values(result.metafile.outputs).find(
    (o) => o.entryPoint === 'src/main/orcad/main.ts'
  )
  const metafiles = [
    launcherResult.metafile,
    result.metafile,
    cliResult.metafile,
    children.metafile
  ]
  const electronImporters = collectImporters(
    metafiles,
    (specifier) => specifier === 'electron' || specifier.startsWith('electron/')
  )
  const sqliteImporters = collectImporters(metafiles, (specifier) => specifier === 'node:sqlite')
  // A bundled UMD factory keeps its relative requires, which fail beside the single-file bundle (#33592).
  const umdInputs = metafiles.flatMap((metafile) =>
    Object.keys(metafile.inputs).filter((file) => /[\\/]lib[\\/]umd[\\/]/.test(file))
  )

  const graphErrors = []
  if (electronImporters.size > 0) {
    graphErrors.push(
      `${electronImporters.size} module(s) in the bundle import electron:\n${[...electronImporters]
        .map((file) => `  - ${file}`)
        .join('\n')}`
    )
  }
  if (sqliteImporters.size > 0) {
    graphErrors.push(
      `${sqliteImporters.size} module(s) in the bundle import node:sqlite:\n${[...sqliteImporters]
        .map((file) => `  - ${file}`)
        .join('\n')}`
    )
  }
  if (umdInputs.length > 0) {
    graphErrors.push(
      `${umdInputs.length} UMD module(s) in the bundle; resolve their ESM build in ORCAD_BUNDLE_PLUGINS:\n${umdInputs
        .map((file) => `  - ${file}`)
        .join('\n')}`
    )
  }

  if (graphErrors.length) {
    throw new Error(graphErrors.join('\n'))
  }
  console.log(
    `[build-orcad] JavaScript verified — ${(output.bytes / 1024 / 1024).toFixed(2)} MB, ${Object.keys(output.inputs).length} modules, zero electron and node:sqlite imports`
  )
}
