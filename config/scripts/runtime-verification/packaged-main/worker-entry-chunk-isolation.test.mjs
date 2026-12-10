import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { auditBuiltOutMainEntries } from '../../../build-plugins/built-main-entry-isolation'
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

  it('verifies every guarded entry in built out/main when present on disk', () => {
    const outMainDir = resolve('out/main')
    if (!existsSync(join(outMainDir, 'index.js'))) {
      return
    }
    expect(auditBuiltOutMainEntries(outMainDir, GUARDED_ENTRY_NAMES)).toEqual([])
  })
})
