import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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
    'require(/* chunk */ "./chunks/node-daemon-12345678.js")'
  ])('follows a transitive chunk request through %s', (source) => {
    const dir = makeTempOutMain()
    writeFileSync(join(dir, 'cli.js'), 'import "./bridge.js"')
    writeFileSync(join(dir, 'bridge.js'), source)
    writeFileSync(join(dir, 'chunks', 'node-daemon-12345678.js'), '')
    expect(auditBuiltCliOutMainEntries(dir, ['cli'])).toEqual([
      'cli: reaches daemon-only chunk chunks/node-daemon-12345678.js'
    ])
  })

  it('keeps encoded parent paths outside the built graph', () => {
    const dir = makeTempOutMain()
    const root = join(dir, 'main')
    mkdirSync(root)
    writeFileSync(join(root, 'worker.js'), 'import "./%2e%2e/outside.js?load"')
    writeFileSync(join(dir, 'outside.js'), 'import "electron"')
    expect(auditBuiltOutMainEntries(root, ['worker'])).toEqual([])
  })

  it('rejects built CLI entries that delete inherited Orca identity or malloc tunables at import time', async () => {
    const outMain = makeTempOutMain()
    writeFileSync(join(outMain, 'clean-cli.js'), 'module.exports = { ok: true };')
    writeFileSync(
      join(outMain, 'scrubbing-pane-cli.js'),
      'delete process.env.ORCA_PANE_KEY; module.exports = {};'
    )
    writeFileSync(
      join(outMain, 'scrubbing-malloc-cli.js'),
      'delete process.env.GLIBC_TUNABLES; module.exports = {};'
    )

    const timings = { timeoutMs: 10_000, killGraceMs: 1_000 }
    await expect(
      smokeLoadCliEntriesPreserveEnv(outMain, ['clean-cli'], timings)
    ).resolves.toBeUndefined()
    await expect(
      smokeLoadCliEntriesPreserveEnv(outMain, ['clean-cli', 'scrubbing-pane-cli'], timings)
    ).rejects.toThrow(/CLI_ENV_MUTATED scrubbing-pane-cli ORCA_PANE_KEY/)
    await expect(
      smokeLoadCliEntriesPreserveEnv(outMain, ['scrubbing-malloc-cli'], timings)
    ).rejects.toThrow(/CLI_ENV_MUTATED scrubbing-malloc-cli GLIBC_TUNABLES/)
  })

  it.each([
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
    [
      `const old = process.env.ORCA_PANE_KEY
      if (old) {
        process.nextTick(() => delete process.env.ORCA_PANE_KEY)
        queueMicrotask(() => { process.env.ORCA_PANE_KEY = old })
      }`,
      /CLI_ENV_MUTATED cli ORCA_PANE_KEY/
    ],
    [
      `const old = process.env.ORCA_PANE_KEY
      if (old) {
        queueMicrotask(() => delete process.env.ORCA_PANE_KEY)
        setImmediate(() => { process.env.ORCA_PANE_KEY = old })
      }`,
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
      'if (!process.env.ORCA_HOST_MALLOC_TUNABLES) delete process.env.GLIBC_TUNABLES',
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
