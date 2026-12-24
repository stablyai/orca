import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  auditBuiltCliOutMainEntries,
  auditBuiltOutMainEntries
} from '../../../build-plugins/built-main-entry-isolation'
import { smokeLoadCliEntriesPreserveEnv } from '../../../build-plugins/plain-node-entry-smoke-guard'
import { CLI_MAIN_ENTRY_NAMES } from '../../../build-plugins/cli-main-entry-names'
import { MAIN_BUILD_ENTRY_POINTS } from '../../../build-plugins/main-build-entry-points'
import {
  GUARDED_ENTRY_NAMES,
  createPlainNodeEntryGuardPlugin
} from '../../../build-plugins/plain-node-entry-guard'
import { WORKER_THREAD_ENTRY_NAMES } from '../../../build-plugins/worker-thread-entry-names'

const tempDirs = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

function makeTempOutMain() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-worker-chunk-isolation-'))
  tempDirs.push(dir)
  mkdirSync(join(dir, 'chunks'), { recursive: true })
  return dir
}

describe('main-build worker and plain-Node entry isolation', () => {
  it('registers every non-index MAIN_BUILD_ENTRY_POINTS entry in GUARDED_ENTRY_NAMES', () => {
    const nonIndexInputs = Object.keys(MAIN_BUILD_ENTRY_POINTS)
      .filter((name) => name !== 'index')
      .sort()
    const guarded = [...new Set(GUARDED_ENTRY_NAMES)].sort()

    expect(guarded).toEqual(nonIndexInputs)
    expect(WORKER_THREAD_ENTRY_NAMES).toContain('claude-conversation-fork-worker-entry')
    expect(WORKER_THREAD_ENTRY_NAMES).toContain('google-pdf-text-worker-entry')
  })

  it('rejects unguarded non-index rollup inputs in buildStart', () => {
    const plugin = createPlainNodeEntryGuardPlugin()
    const input = {
      ...MAIN_BUILD_ENTRY_POINTS,
      'unregistered-worker-entry': '/tmp/unregistered-worker-entry.ts'
    }
    expect(() => plugin.buildStart.call({}, { input })).toThrow(/unregistered-worker-entry/)
  })

  it('rejects transitive electron requires and main-startup/main-lazy chunks in built out/main graphs', () => {
    const outMain = makeTempOutMain()
    const write = (file, code) => writeFileSync(join(outMain, file), code)
    write('clean-worker.js', 'module.exports = require("./chunks/packed-workers-1234.js")')
    write('chunks/packed-workers-1234.js', 'module.exports = { ok: 1 }')
    write('leaking-worker.js', 'module.exports = require("./chunks/main-lazy-agents-abcd.js")')
    write('chunks/main-lazy-agents-abcd.js', 'module.exports = require("./main-startup-efgh.js")')
    write('chunks/main-startup-efgh.js', 'module.exports = require("node:electron")')

    expect(auditBuiltOutMainEntries(outMain, ['clean-worker'])).toEqual([])
    expect(auditBuiltOutMainEntries(outMain, ['leaking-worker'])).toEqual([
      'leaking-worker: reaches Electron-main chunk chunks/main-lazy-agents-abcd.js',
      'leaking-worker: reaches Electron-main chunk chunks/main-startup-efgh.js',
      'leaking-worker: reaches electron require/import in chunks/main-startup-efgh.js'
    ])
  })

  it('only permits exact shared daemon chunk names, including hashes with hyphens', () => {
    const dir = makeTempOutMain()
    const shared = 'node-daemon-startup-Dd-FBSJt.js'
    const privateChunk = 'node-daemon-startup-private-12345678.js'
    writeFileSync(join(dir, 'cli.js'), `require('./chunks/${shared}')`)
    writeFileSync(join(dir, 'chunks', shared), `require('./${privateChunk}')`)
    writeFileSync(join(dir, 'chunks', privateChunk), '')
    expect(auditBuiltCliOutMainEntries(dir, ['cli'])).toEqual([
      'cli: reaches daemon-only chunk chunks/node-daemon-startup-private-12345678.js'
    ])
  })

  it.each([
    'import "./%63hunks/node-daemon-12345678.js?load#private"',
    'export {} from "./chunks/node-daemon-12345678.js"',
    'export * from "./chunks/node-daemon-12345678.js"',
    'import(/* chunk */ "./chunks/node-daemon-12345678.js")',
    'require(require.resolve("./chunks/node-daemon-12345678.js"))',
    'function get() { const load = createRequire(__filename); return load("./chunks/node-daemon-12345678.js") }',
    'createRequire((0, require("node:url").pathToFileURL)(__filename).href)("./chunks/node-daemon-12345678.js")',
    'createRequire(import.meta.url)("./chunks/node-daemon-12345678.js")',
    'createRequire(__filename)(`./chunks/node-daemon-12345678.js`)'
  ])('follows a literal module edge through %s', (source) => {
    const dir = makeTempOutMain()
    writeFileSync(join(dir, 'cli.js'), 'import { value } from "./bridge.mjs"')
    writeFileSync(join(dir, 'bridge.mjs'), source)
    writeFileSync(join(dir, 'chunks', 'node-daemon-12345678.js'), 'export * from "electron/main"')
    expect(auditBuiltCliOutMainEntries(dir, ['cli'])).toEqual([
      'cli: reaches daemon-only chunk chunks/node-daemon-12345678.js'
    ])
    expect(auditBuiltOutMainEntries(dir, ['cli'])).toEqual([
      'cli: reaches host bootstrap in chunks/node-daemon-12345678.js',
      'cli: reaches electron require/import in chunks/node-daemon-12345678.js'
    ])
  })

  it.each([
    ['createRequire(__filename)', ''],
    ['createRequire(import.meta.url)', ''],
    ['load', 'const load = createRequire(import.meta.url)'],
    ['module.require', '']
  ])('audits compiled calls to %s', async (loader, declaration) => {
    const dir = makeTempOutMain()
    const input = join(dir, 'source.mjs')
    writeFileSync(
      input,
      `import { createRequire } from 'node:module'
       ${declaration}
       export function getHost() { return ${loader}('./chunks/node-daemon-12345678.js') }`
    )
    const { output } = await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        ssr: input,
        minify: 'oxc',
        write: false,
        rollupOptions: { output: { format: 'cjs' } }
      }
    })
    writeFileSync(join(dir, 'worker.js'), output[0].code)
    writeFileSync(join(dir, 'chunks', 'node-daemon-12345678.js'), '')
    expect(auditBuiltOutMainEntries(dir, ['worker'])).toEqual([
      'worker: reaches host bootstrap in chunks/node-daemon-12345678.js'
    ])
    expect(auditBuiltCliOutMainEntries(dir, ['worker'])).toEqual([
      'worker: reaches daemon-only chunk chunks/node-daemon-12345678.js'
    ])
  })

  it('ignores shadowed and reassigned loader names', () => {
    const dir = makeTempOutMain()
    writeFileSync(
      join(dir, 'cli.js'),
      `
      var e = createRequire(__filename), f = createRequire(__filename)
      function read(e) { return e('electron') }
      f = other
      f('electron')
    `
    )
    expect(auditBuiltOutMainEntries(dir, ['cli'])).toEqual([])
  })

  it.each(['backend/node-service-environment', 'usage-scan-worker-entry'])(
    'rejects a host token in a generically named lazy chunk reached by %s',
    async (name) => {
      const dir = makeTempOutMain()
      const host = join(dir, 'src/main/ipc/pty/host-env')
      mkdirSync(host, { recursive: true })
      writeFileSync(join(host, 'host-process-token.ts'), 'export const token = Symbol()')
      const input = join(dir, 'entry.ts')
      writeFileSync(
        input,
        "export const load = () => import('./src/main/ipc/pty/host-env/host-process-token')"
      )
      const { output } = await build({
        configFile: false,
        logLevel: 'silent',
        build: {
          ssr: true,
          write: false,
          rollupOptions: {
            input: { [name]: input },
            output: { chunkFileNames: 'chunks/shared-[hash].js' }
          }
        }
      })
      const bundle = Object.fromEntries(output.map((chunk) => [chunk.fileName, chunk]))
      const plugin = createPlainNodeEntryGuardPlugin()
      expect(() => plugin.writeBundle.call({ meta: {} }, {}, bundle)).toThrow(
        /host bootstrap module.*host-process-token/
      )
    }
  )

  it('resolves file URLs, absolute paths and createRequire bases inside the build root', () => {
    const dir = makeTempOutMain()
    const target = join(dir, 'chunks', 'bridge.cjs')
    const base = JSON.stringify(target)
    writeFileSync(target, 'require("electron")')
    writeFileSync(join(dir, 'url.js'), `export {} from "${pathToFileURL(target).href}?q#h"`)
    writeFileSync(join(dir, 'absolute.js'), `require(${base})`)
    writeFileSync(join(dir, 'loader.js'), `createRequire(${base})('./bridge.cjs')`)
    writeFileSync(
      join(dir, 'saved.js'),
      `function run() { return load('./bridge.cjs') } const load = createRequire(${base})`
    )
    expect(auditBuiltOutMainEntries(dir, ['url', 'absolute', 'loader', 'saved'])).toEqual([
      'url: reaches electron require/import in chunks/bridge.cjs',
      'absolute: reaches electron require/import in chunks/bridge.cjs',
      'loader: reaches electron require/import in chunks/bridge.cjs',
      'saved: reaches electron require/import in chunks/bridge.cjs'
    ])
  })

  it('excludes encoded parent paths, file URLs and absolute paths outside the root', () => {
    const dir = makeTempOutMain()
    const root = join(dir, 'main')
    const outside = join(dir, 'outside.js')
    mkdirSync(root)
    writeFileSync(
      join(root, 'worker.js'),
      `
      import "./%2e%2e/outside.js?load"
      import("${pathToFileURL(outside).href}")
      require(${JSON.stringify(outside)})
    `
    )
    writeFileSync(outside, 'import "electron"')
    expect(auditBuiltOutMainEntries(root, ['worker'])).toEqual([])
  })

  it('accepts CLI entries that only change unrelated keys and child copies', async () => {
    const dir = makeTempOutMain()
    writeFileSync(
      join(dir, 'cli.js'),
      `
      const child = { ...process.env }
      delete child.ORCA_PANE_KEY
      process.env.UNRELATED = "value"
      process.on("exit", () => delete process.env.UNRELATED)
    `
    )
    await smokeLoadCliEntriesPreserveEnv(dir, ['cli'], { timeoutMs: 10_000, killGraceMs: 1_000 })
  })

  it.each([
    ['delete process.env.GLIBC_TUNABLES', /CLI_ENV_MUTATED cli GLIBC_TUNABLES/],
    ['process.env.ORCA_PANE_KEY ??= "oops"', /CLI_ENV_MUTATED cli ORCA_PANE_KEY/],
    [
      'if (process.env.GLIBC_TUNABLES && !process.env.ORCA_HOST_MALLOC_TUNABLES) delete process.env.GLIBC_TUNABLES',
      /CLI_ENV_MUTATED cli GLIBC_TUNABLES/
    ],
    [
      'if (process.env.ORCA_PANE_KEY) process.env.ORCA_PANE_KEY = process.env.ORCA_PANE_KEY',
      /CLI_ENV_MUTATED cli ORCA_PANE_KEY/
    ],
    [
      `const descriptor = Object.getOwnPropertyDescriptor(process.env, 'ORCA_PANE_KEY')
      if (descriptor) Object.defineProperty(process.env, 'ORCA_PANE_KEY', descriptor)`,
      /CLI_ENV_MUTATED cli ORCA_PANE_KEY/
    ],
    [
      `process.once('beforeExit', () => setImmediate(() => {
        process.once('exit', () => delete process.env.ORCA_PANE_KEY)
      }))`,
      /CLI_ENV_MUTATED cli ORCA_PANE_KEY/
    ],
    ['process.exit(0)', /CLI_ENV_FORCED_EXIT cli 0/],
    ['process.exitCode = 7', /exit 7/],
    [
      'require("node:child_process").spawn(process.execPath, ["-e", ""], { stdio: "inherit" })',
      /ERR_ACCESS_DENIED/
    ]
  ])('rejects an unsafe CLI import of %s', async (source, error) => {
    const dir = makeTempOutMain()
    writeFileSync(join(dir, 'cli.js'), source)
    await expect(
      smokeLoadCliEntriesPreserveEnv(dir, ['cli'], { timeoutMs: 10_000, killGraceMs: 1_000 })
    ).rejects.toThrow(error)
  })

  it('rejects a protected mutation inside an asynchronous CLI invocation', async () => {
    const dir = makeTempOutMain()
    const name = 'backend/node-service-environment'
    mkdirSync(join(dir, 'backend'))
    writeFileSync(
      join(dir, `${name}.js`),
      `
      exports.createNodeServiceEnvironment = async () => {
        await new Promise(resolve => setImmediate(resolve))
        delete process.env.ORCA_PANE_KEY
      }
    `
    )
    await expect(
      smokeLoadCliEntriesPreserveEnv(dir, [name], { timeoutMs: 10_000, killGraceMs: 1_000 })
    ).rejects.toThrow(/CLI_ENV_MUTATED backend\/node-service-environment ORCA_PANE_KEY/)
  })

  it('checks each CLI entry with a fresh module cache', async () => {
    const dir = makeTempOutMain()
    writeFileSync(join(dir, 'first.js'), 'globalThis.initialized = true')
    writeFileSync(
      join(dir, 'second.js'),
      'if (!globalThis.initialized) delete process.env.ORCA_PANE_KEY'
    )
    await expect(
      smokeLoadCliEntriesPreserveEnv(dir, ['first', 'second'], {
        timeoutMs: 10_000,
        killGraceMs: 1_000
      })
    ).rejects.toThrow(/CLI_ENV_MUTATED second ORCA_PANE_KEY/)
  })

  async function closeOneCliBundle(electronViteMode) {
    const dir = makeTempOutMain()
    const name = 'filesystem/macos-tree-clone'
    mkdirSync(join(dir, 'filesystem'), { recursive: true })
    // Import-time mutation is exactly what the production smoke must reject.
    writeFileSync(join(dir, `${name}.js`), 'delete process.env.ORCA_PANE_KEY\n')
    const previous = process.env.NODE_ENV_ELECTRON_VITE
    process.env.NODE_ENV_ELECTRON_VITE = electronViteMode
    try {
      const plugin = createPlainNodeEntryGuardPlugin({ timeoutMs: 10_000, killGraceMs: 1_000 })
      plugin.writeBundle.call(
        { meta: { watchMode: false } },
        { dir },
        {
          [`${name}.js`]: {
            type: 'chunk',
            fileName: `${name}.js`,
            name,
            isEntry: true,
            moduleIds: [],
            imports: [],
            dynamicImports: [],
            code: 'exports.ok = true\n'
          }
        }
      )
      await plugin.closeBundle.call({ meta: { watchMode: false } })
    } finally {
      if (previous === undefined) {
        delete process.env.NODE_ENV_ELECTRON_VITE
      } else {
        process.env.NODE_ENV_ELECTRON_VITE = previous
      }
    }
  }

  it('skips the CLI environment smoke on an electron-vite dev build that is not watching', async () => {
    await closeOneCliBundle('development')
  })

  it('keeps the CLI environment smoke on an electron-vite production build', async () => {
    await expect(closeOneCliBundle('production')).rejects.toThrow(/CLI environment probes failed/)
  })

  it('verifies every guarded entry in built out/main when present on disk', () => {
    const outMainDir = resolve('out/main')
    if (!existsSync(join(outMainDir, 'index.js'))) {
      return
    }
    expect(auditBuiltOutMainEntries(outMainDir, GUARDED_ENTRY_NAMES)).toEqual([])
    expect(auditBuiltCliOutMainEntries(outMainDir, CLI_MAIN_ENTRY_NAMES)).toEqual([])
  })
})
