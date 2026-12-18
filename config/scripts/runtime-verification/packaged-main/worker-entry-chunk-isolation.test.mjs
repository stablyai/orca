import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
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
    expect(() =>
      plugin.buildStart.call(
        {},
        {
          input: {
            ...MAIN_BUILD_ENTRY_POINTS,
            'unregistered-worker-entry': '/tmp/unregistered-worker-entry.ts'
          }
        }
      )
    ).toThrow(/unregistered-worker-entry/)
  })

  it('rejects transitive electron requires and main-startup/main-lazy chunks in built out/main graphs', () => {
    const outMain = makeTempOutMain()
    writeFileSync(
      join(outMain, 'clean-worker.js'),
      'const shared = require("./chunks/packed-workers-1234.js"); module.exports = shared;'
    )
    writeFileSync(join(outMain, 'chunks', 'packed-workers-1234.js'), 'module.exports = { ok: 1 };')

    writeFileSync(
      join(outMain, 'leaking-worker.js'),
      'module.exports = require("./chunks/main-lazy-agents-abcd.js");'
    )
    writeFileSync(
      join(outMain, 'chunks', 'main-lazy-agents-abcd.js'),
      'module.exports = require("./main-startup-efgh.js");'
    )
    writeFileSync(
      join(outMain, 'chunks', 'main-startup-efgh.js'),
      'module.exports = require("node:electron");'
    )

    expect(auditBuiltOutMainEntries(outMain, ['clean-worker'])).toEqual([])
    expect(auditBuiltOutMainEntries(outMain, ['leaking-worker'])).toEqual([
      'leaking-worker: reaches Electron-main chunk chunks/main-lazy-agents-abcd.js',
      'leaking-worker: reaches Electron-main chunk chunks/main-startup-efgh.js',
      'leaking-worker: reaches electron require/import in chunks/main-startup-efgh.js'
    ])
  })

  it('rejects CLI entries reaching pure daemon-only chunks while allowing shared daemon chunks', () => {
    const outMain = makeTempOutMain()
    writeFileSync(
      join(outMain, 'clean-cli.js'),
      'module.exports = require("./chunks/node-daemon-startup-Dd-FBSJt.js");'
    )
    writeFileSync(
      join(outMain, 'chunks', 'node-daemon-startup-Dd-FBSJt.js'),
      'module.exports = {};'
    )

    writeFileSync(
      join(outMain, 'leaking-cli.js'),
      'module.exports = require("./chunks/node-cli-abcd.js");'
    )
    writeFileSync(
      join(outMain, 'chunks', 'node-cli-abcd.js'),
      'module.exports = require("./node-daemon-efgh.js");'
    )
    writeFileSync(
      join(outMain, 'chunks', 'node-daemon-efgh.js'),
      'module.exports = require("./node-daemon-emulation-ijkl.js");'
    )
    writeFileSync(join(outMain, 'chunks', 'node-daemon-emulation-ijkl.js'), 'module.exports = {};')

    expect(auditBuiltCliOutMainEntries(outMain, ['clean-cli'])).toEqual([])
    expect(auditBuiltCliOutMainEntries(outMain, ['leaking-cli'])).toEqual([
      'leaking-cli: reaches daemon-only chunk chunks/node-daemon-efgh.js',
      'leaking-cli: reaches daemon-only chunk chunks/node-daemon-emulation-ijkl.js'
    ])
  })

  it('follows static ESM imports and re-exports to exact daemon chunk names', () => {
    const dir = makeTempOutMain()
    writeFileSync(join(dir, 'cli.js'), 'import { value } from "./bridge.js"')
    writeFileSync(
      join(dir, 'bridge.js'),
      'export { value } from "./chunks/node-daemon-abcdefgh.js"'
    )
    writeFileSync(join(dir, 'chunks', 'node-daemon-abcdefgh.js'), 'export const value = 1')
    writeFileSync(
      join(dir, 'other.js'),
      'import "./chunks/node-daemon-startup-private-12345678.js"'
    )
    writeFileSync(join(dir, 'chunks', 'node-daemon-startup-private-12345678.js'), '')

    expect(auditBuiltCliOutMainEntries(dir, ['cli', 'other'])).toEqual([
      'cli: reaches daemon-only chunk chunks/node-daemon-abcdefgh.js',
      'other: reaches daemon-only chunk chunks/node-daemon-startup-private-12345678.js'
    ])
  })

  it.each([
    'export {} from "./chunks/node-daemon-12345678.js"',
    'export * from "./chunks/node-daemon-12345678.js#private"',
    'import "./chunks/node-daemon-12345678.js?load"',
    'import "./%63hunks/node-daemon-12345678.js?load#private"',
    'import(/* chunk */ "./chunks/node-daemon-12345678.js")',
    'require(/* chunk */ "./chunks/node-daemon-12345678.js")',
    'module["require"]("./chunks/node-daemon-12345678.js")',
    'const load = require("node:module").createRequire(__filename); load("./chunks/node-daemon-12345678.js")',
    'const load = require("module").createRequire(__filename); load(load.resolve("./chunks/node-daemon-12345678.js"))',
    'const { createRequire: make } = require("module"); make(__filename)("./chunks/node-daemon-12345678.js")',
    'const load = module["require"].bind(module); load("./chunks/node-daemon-12345678.js")',
    'function read() { load("./chunks/node-daemon-12345678.js") } const load = require',
    'require(require.resolve("./chunks/node-daemon-12345678.js"))'
  ])('follows a transitive chunk request through %s', (source) => {
    const dir = makeTempOutMain()
    writeFileSync(join(dir, 'cli.js'), 'import "./bridge.js"')
    writeFileSync(join(dir, 'bridge.js'), source)
    writeFileSync(join(dir, 'chunks', 'node-daemon-12345678.js'), '')
    expect(auditBuiltCliOutMainEntries(dir, ['cli'])).toEqual([
      'cli: reaches daemon-only chunk chunks/node-daemon-12345678.js'
    ])
  })

  it('follows file URLs, absolute paths and JS module bridges inside the build root', () => {
    const dir = makeTempOutMain()
    const target = join(dir, 'chunks', 'node-daemon-12345678.js')
    writeFileSync(target, '')
    writeFileSync(join(dir, 'url.js'), `export {} from "${pathToFileURL(target).href}?q#h"`)
    writeFileSync(join(dir, 'absolute.js'), `require(${JSON.stringify(target)})`)
    writeFileSync(join(dir, 'esm.js'), 'import "./bridge.mjs"')
    writeFileSync(join(dir, 'bridge.mjs'), 'import "./bridge.cjs"')
    writeFileSync(join(dir, 'bridge.cjs'), 'require("./chunks/node-daemon-12345678.js")')
    expect(auditBuiltCliOutMainEntries(dir, ['url', 'absolute', 'esm'])).toEqual([
      'url: reaches daemon-only chunk chunks/node-daemon-12345678.js',
      'absolute: reaches daemon-only chunk chunks/node-daemon-12345678.js',
      'esm: reaches daemon-only chunk chunks/node-daemon-12345678.js'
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
    [
      'const e = process.env; if (e.ORCA_PANE_KEY && e.ORCA_TERMINAL_HANDLE && !e.ORCA_AGENT_SESSION_ID && !e.ORCA_AGENT_TEAMS_SHIM_BIN) delete e.ORCA_PANE_KEY',
      /CLI_ENV_MUTATED cli ORCA_PANE_KEY/
    ],
    ['delete process.env.GLIBC_TUNABLES', /CLI_ENV_MUTATED cli GLIBC_TUNABLES/],
    [
      `const env = process.env
      if (env.ORCA_PANE_KEY && env.ORCA_TERMINAL_HANDLE && env.ORCA_AGENT_SESSION_ID &&
          !env.ORCA_AGENT_TEAMS_TEAM_ID) delete env.ORCA_PANE_KEY`,
      /CLI_ENV_MUTATED cli ORCA_PANE_KEY/
    ],
    [
      `const env = process.env
      if (env.ORCA_AGENT_TEAMS_SHIM_BIN && !env.ORCA_AGENT_TEAMS_TEAM_ID)
        delete env.ORCA_AGENT_TEAMS_SHIM_BIN`,
      /CLI_ENV_MUTATED cli ORCA_AGENT_TEAMS_SHIM_BIN/
    ],
    [
      `const { GLIBC_TUNABLES: user, ORCA_HOST_MALLOC_TUNABLES: marker } = process.env
      if (user && marker && user !== marker) delete process.env.GLIBC_TUNABLES`,
      /CLI_ENV_MUTATED cli GLIBC_TUNABLES/
    ],
    [
      `process.once('beforeExit', async () => {
        await 0
        await 0
        process.once('exit', () => delete process.env.ORCA_PANE_KEY)
      })`,
      /CLI_ENV_MUTATED cli ORCA_PANE_KEY/
    ],
    [
      `const key = process.platform === 'win32' ? 'orca_pane_key' : 'ORCA_PANE_KEY'
      const old = process.env[key]
      if (old) {
        queueMicrotask(() => process.nextTick(() => delete process.env[key]))
        setImmediate(() => { process.env[key] = old })
      }`,
      /CLI_ENV_MUTATED cli ORCA_PANE_KEY/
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
    ['process.exit(0)', /CLI_ENV_FORCED_EXIT cli 0/],
    [
      "process.once('beforeExit', () => setImmediate(() => process.exit(0)))",
      /CLI_ENV_FORCED_EXIT cli 0/
    ],
    [
      `process.once('beforeExit', () => setImmediate(() => {
        process.once('exit', () => delete process.env.ORCA_PANE_KEY)
      }))`,
      /CLI_ENV_MUTATED cli ORCA_PANE_KEY/
    ],
    ['process.exitCode = 7', /exit 7/],
    ['queueMicrotask(() => delete process.env.ORCA_PANE_KEY)', /CLI_ENV_MUTATED cli ORCA_PANE_KEY/],
    [
      'process.nextTick(() => delete process.env.ORCA_PANE_KEY)',
      /CLI_ENV_MUTATED cli ORCA_PANE_KEY/
    ],
    ['process.env.ORCA_PANE_KEY ??= "oops"', /CLI_ENV_MUTATED cli ORCA_PANE_KEY/],
    [
      'if (process.env.GLIBC_TUNABLES && !process.env.ORCA_HOST_MALLOC_TUNABLES) delete process.env.GLIBC_TUNABLES',
      /CLI_ENV_MUTATED cli GLIBC_TUNABLES/
    ],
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

  it('verifies every guarded entry in built out/main when present on disk', () => {
    const outMainDir = resolve('out/main')
    if (!existsSync(join(outMainDir, 'index.js'))) {
      return
    }
    expect(auditBuiltOutMainEntries(outMainDir, GUARDED_ENTRY_NAMES)).toEqual([])
    expect(auditBuiltCliOutMainEntries(outMainDir, CLI_MAIN_ENTRY_NAMES)).toEqual([])
  })
})
