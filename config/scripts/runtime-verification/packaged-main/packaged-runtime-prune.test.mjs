import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  createPackagedRuntimeNodeModuleResources,
  prunePackagedNodePty,
  prunePackagedRuntimeNodeModules,
  prunePackagedUnusedSharedFiles,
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
      [
        "/** @type {import('./src/types.d.ts').Options} */",
        "import { loadStatic } from './src/static.js'",
        "import './retained.js' // require('./src/line-comment.js')",
        "import 'gone'",
        "const delimiter = '/* //'; require('./src/sync.js')",
        "const literal = `*/ ${/* import('./src/template-comment.js') */ import('./src/async.js')}`",
        "try { require('./build/addon.node') } catch {}"
      ].join('\n')
    )
    writeFileSync(join(packageDir, 'retained.js'), '')
    for (const filename of [
      'types.d.ts',
      'static.js',
      'line-comment.js',
      'sync.js',
      'template-comment.js',
      'async.js'
    ]) {
      writeFileSync(join(packageDir, 'src', filename), '')
    }
    mkdirSync(join(nodeModulesDir, 'gone'))
    writeFileSync(join(nodeModulesDir, 'gone', 'package.json'), '{"name":"gone"}')
    const pathsBeforePrune = snapshotRuntimeModulePaths(nodeModulesDir)

    rmSync(join(packageDir, 'src'), { recursive: true })
    rmSync(join(nodeModulesDir, 'gone'), { recursive: true })

    expect(prunedRuntimeModuleReferences(nodeModulesDir, pathsBeforePrune)).toEqual([
      'ffi/index.js -> ./src/async.js',
      'ffi/index.js -> ./src/static.js',
      'ffi/index.js -> ./src/sync.js',
      'ffi/index.js -> gone'
    ])
  })

  it('scopes exemptPaths to package.json exports so retained JS imports to pruned files still fail', () => {
    resourcesDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-runtime-prune-')))
    const nodeModulesDir = join(resourcesDir, 'node_modules')
    const sdkDir = join(nodeModulesDir, '@anthropic-ai', 'claude-agent-sdk')
    mkdirSync(sdkDir, { recursive: true })
    writeFileSync(
      join(sdkDir, 'package.json'),
      JSON.stringify({
        name: '@anthropic-ai/claude-agent-sdk',
        exports: {
          '.': { import: './sdk.mjs' },
          './bridge': { import: './bridge.mjs' },
          './core': { import: './core.mjs' }
        }
      })
    )
    writeFileSync(join(sdkDir, 'sdk.mjs'), "import './bridge.mjs'\n")
    writeFileSync(join(sdkDir, 'bridge.mjs'), 'export const bridge = 1\n')
    writeFileSync(join(sdkDir, 'core.mjs'), 'export const core = 1\n')
    const pathsBeforePrune = snapshotRuntimeModulePaths(nodeModulesDir)

    rmSync(join(sdkDir, 'bridge.mjs'))
    rmSync(join(sdkDir, 'core.mjs'))

    const exemptPaths = [
      join('@anthropic-ai', 'claude-agent-sdk', 'bridge.mjs'),
      join('@anthropic-ai', 'claude-agent-sdk', 'core.mjs')
    ]
    // package.json ./core export is exempted, but sdk.mjs importing ./bridge.mjs must still be flagged.
    expect(prunedRuntimeModuleReferences(nodeModulesDir, pathsBeforePrune, exemptPaths)).toEqual([
      '@anthropic-ai/claude-agent-sdk/sdk.mjs -> ./bridge.mjs'
    ])
  })

  it('preserves node-pty build/Debug and Unix prebuilds unless build/Release is verified for the target arch', () => {
    const makeElf64 = (type, machine) => {
      const buf = Buffer.alloc(20)
      buf[0] = 0x7f
      buf[1] = 0x45
      buf[2] = 0x4c
      buf[3] = 0x46
      buf[4] = 2 // ELFCLASS64
      buf[5] = 1 // little-endian
      buf.writeUInt16LE(type, 16)
      buf.writeUInt16LE(machine, 18)
      return buf
    }

    resourcesDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-runtime-prune-')))
    const nodePtyDir = join(resourcesDir, 'node_modules', 'node-pty')
    mkdirSync(join(nodePtyDir, 'build', 'Release', 'obj.target'), { recursive: true })
    mkdirSync(join(nodePtyDir, 'build', 'Debug', 'obj.target'), { recursive: true })
    mkdirSync(join(nodePtyDir, 'prebuilds', 'linux-x64'), { recursive: true })
    mkdirSync(join(nodePtyDir, 'bin', 'linux-x64-123'), { recursive: true })
    writeFileSync(join(nodePtyDir, 'build', 'Makefile'), 'all:\n')
    writeFileSync(join(nodePtyDir, 'build', 'Debug', 'pty.node'), makeElf64(3, 0x3e))
    writeFileSync(join(nodePtyDir, 'prebuilds', 'linux-x64', 'pty.node'), makeElf64(3, 0x3e))
    writeFileSync(join(nodePtyDir, 'bin', 'linux-x64-123', 'node-pty.node'), makeElf64(3, 0x3e))
    // Relocatable object (ET_REL = 1), not a loadable ET_DYN shared library.
    writeFileSync(join(nodePtyDir, 'build', 'Release', 'pty.node'), makeElf64(1, 0x3e))

    prunePackagedNodePty(resourcesDir, 'linux', 'x64')
    expect(existsSync(join(nodePtyDir, 'build', 'Debug', 'pty.node'))).toBe(true)
    expect(existsSync(join(nodePtyDir, 'build', 'Debug', 'obj.target'))).toBe(false)
    expect(existsSync(join(nodePtyDir, 'build', 'Makefile'))).toBe(false)
    expect(existsSync(join(nodePtyDir, 'prebuilds', 'linux-x64', 'pty.node'))).toBe(true)
    expect(existsSync(join(nodePtyDir, 'bin', 'linux-x64-123', 'node-pty.node'))).toBe(true)

    // Once build/Release/pty.node is a valid 64-bit ET_DYN x64 ELF, Debug/prebuilds/bin are pruned.
    writeFileSync(join(nodePtyDir, 'build', 'Release', 'pty.node'), makeElf64(3, 0x3e))
    prunePackagedNodePty(resourcesDir, 'linux', 'x64')
    expect(existsSync(join(nodePtyDir, 'build', 'Release', 'pty.node'))).toBe(true)
    expect(existsSync(join(nodePtyDir, 'build', 'Debug'))).toBe(false)
    expect(existsSync(join(nodePtyDir, 'prebuilds'))).toBe(false)
    expect(existsSync(join(nodePtyDir, 'bin'))).toBe(false)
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

  it('prunes stray MSVC .obj build intermediates alongside .pdb/.lib/.exp while keeping .node binaries', () => {
    resourcesDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-runtime-prune-')))
    const addonDir = join(resourcesDir, 'node_modules', '@orca', 'windows-security')
    const objDir = join(addonDir, 'build', 'Release', 'obj', 'windows_security')
    mkdirSync(objDir, { recursive: true })
    writeFileSync(join(addonDir, 'package.json'), '{"name":"@orca/windows-security"}')
    writeFileSync(join(addonDir, 'build', 'Release', 'orca_windows_security.node'), 'addon-binary')
    writeFileSync(join(addonDir, 'build', 'Release', 'orca_windows_security.pdb'), 'pdb')
    writeFileSync(join(objDir, 'security.obj'), 'msvc-object-file')

    prunePackagedRuntimeNodeModules(resourcesDir, 'win32', 'x64')

    expect(existsSync(join(addonDir, 'build', 'Release', 'orca_windows_security.node'))).toBe(true)
    expect(existsSync(join(addonDir, 'build', 'Release', 'orca_windows_security.pdb'))).toBe(false)
    expect(existsSync(join(objDir, 'security.obj'))).toBe(false)
  })

  it('keeps shared worker entries spawned by path, and their reachable files', () => {
    resourcesDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-runtime-prune-')))
    const outDir = join(resourcesDir, 'app.asar.unpacked', 'out')
    const hostStoreDir = join(outDir, 'shared', 'remote-runtime', 'host-store')
    mkdirSync(join(outDir, 'cli'), { recursive: true })
    mkdirSync(hostStoreDir, { recursive: true })
    writeFileSync(
      join(outDir, 'cli', 'index.js'),
      "require('../shared/remote-runtime/host-store/client.js')\n"
    )
    // The client spawns the worker by filename string; no require reaches the entry (#71406).
    writeFileSync(
      join(hostStoreDir, 'client.js'),
      "const entry = 'runtime-environment-store-worker-entry.js'\n"
    )
    writeFileSync(
      join(hostStoreDir, 'runtime-environment-store-worker-entry.js'),
      "require('./batch.js')\n"
    )
    writeFileSync(join(hostStoreDir, 'batch.js'), 'module.exports = {}\n')
    writeFileSync(join(hostStoreDir, 'unused.js'), 'module.exports = {}\n')

    prunePackagedUnusedSharedFiles(resourcesDir)

    expect(existsSync(join(hostStoreDir, 'client.js'))).toBe(true)
    expect(existsSync(join(hostStoreDir, 'runtime-environment-store-worker-entry.js'))).toBe(true)
    expect(existsSync(join(hostStoreDir, 'batch.js'))).toBe(true)
    expect(existsSync(join(hostStoreDir, 'unused.js'))).toBe(false)
  })
})
