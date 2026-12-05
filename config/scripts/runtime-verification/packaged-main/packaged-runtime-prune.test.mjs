import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  createPackagedRuntimeNodeModuleResources,
  prunePackagedRuntimeNodeModules,
  readPackage
} = require('../../../packaged-runtime-node-modules.cjs')
const { copyPackagedTranscribeCpp } = require('../../../packaged-transcribe-cpp.cjs')
const {
  prunedRuntimeModuleReferences,
  snapshotRuntimeModulePaths
} = require('../../../packaged-runtime-module-references.cjs')

describe('packaged runtime node_modules prune', () => {
  let resourcesDir

  afterEach(() => {
    rmSync(resourcesDir, { recursive: true, force: true })
  })

  it('flags only imports whose target the prune deleted', () => {
    resourcesDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-runtime-prune-')))
    const nodeModulesDir = join(resourcesDir, 'node_modules')
    const packageDir = join(nodeModulesDir, 'ffi')
    mkdirSync(join(packageDir, 'src'), { recursive: true })
    writeFileSync(
      join(packageDir, 'package.json'),
      JSON.stringify({ name: 'ffi', exports: { '.': { import: './index.js' } } })
    )
    writeFileSync(
      join(packageDir, 'index.js'),
      "import { loadStatic } from './src/static.js'\nimport 'gone'\ntry { require('./build/addon.node') } catch {}\n"
    )
    writeFileSync(join(packageDir, 'src', 'static.js'), 'export const loadStatic = () => null\n')
    mkdirSync(join(nodeModulesDir, 'gone'))
    writeFileSync(join(nodeModulesDir, 'gone', 'package.json'), '{"name":"gone"}')
    const pathsBeforePrune = snapshotRuntimeModulePaths(nodeModulesDir)

    rmSync(join(packageDir, 'src'), { recursive: true })
    rmSync(join(nodeModulesDir, 'gone'), { recursive: true })

    expect(prunedRuntimeModuleReferences(nodeModulesDir, pathsBeforePrune)).toEqual([
      'ffi/index.js -> ./src/static.js',
      'ffi/index.js -> gone'
    ])
  })

  it('keeps every file the installed runtime packages import', { timeout: 120_000 }, () => {
    resourcesDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-runtime-prune-')))
    for (const { from, to } of createPackagedRuntimeNodeModuleResources(process.platform)) {
      cpSync(from, join(resourcesDir, to), {
        recursive: true,
        dereference: true,
        // Why not the returned electron-builder globs: cpSync takes a predicate. This mirrors their
        // process-host dist-only and native .staging/.unusable rules; extra files only widen the walk.
        filter: (source) =>
          !relative(from, source)
            .split(sep)
            .some(
              (segment) => segment === 'node_modules' || /\.(?:staging|unusable)-/.test(segment)
            )
      })
    }
    copyPackagedTranscribeCpp(readPackage, resourcesDir, process.platform, process.arch)

    // Throws when a prune rule deletes a file a packaged entry point imports (#52890).
    expect(() =>
      prunePackagedRuntimeNodeModules(resourcesDir, process.platform, process.arch)
    ).not.toThrow()
  })
})
