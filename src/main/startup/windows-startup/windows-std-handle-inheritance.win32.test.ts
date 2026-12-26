import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runProcessSync } from '@orca/process-host'
import {
  loadWindowsSecurity,
  resetWindowsSecurityLoadForTests
} from '../../../shared/secure-storage/windows-security-addon'
import {
  clearWindowsStdHandleInheritance,
  withDetachedWindowsStdHandles
} from './windows-std-handle-inheritance'

const describeOnWindows = process.platform === 'win32' ? describe : describe.skip
const ADDON = resolve(__dirname, '..', '..', '..', '..', 'native', 'windows-security', 'index.js')

describeOnWindows('Windows std-handle detachment against the real addon', () => {
  afterEach(() => {
    resetWindowsSecurityLoadForTests()
  })

  it('detaches pipe std handles only during the callback and restores them on return and throw', () => {
    const script = `
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const addon = require(${JSON.stringify(ADDON)})

assert.deepEqual(addon.clearStdHandleInheritance(), [])
assert.equal(addon.withDetachedStdHandles(() => 'returned'), 'returned')
assert.equal(
  addon.withDetachedStdHandles(() => addon.withDetachedStdHandles(() => 42)),
  42
)
assert.throws(() => {
  addon.withDetachedStdHandles(() => {
    throw new Error('boom')
  })
}, /boom/)
assert.throws(() => addon.withDetachedStdHandles(123), TypeError)

const inherited = spawnSync(
  process.execPath,
  ['-e', 'process.stdout.write("restored-pipe-output")'],
  { stdio: 'inherit', windowsHide: true }
)
assert.equal(inherited.status, 0)
`
    const run = runProcessSync({
      program: process.execPath,
      args: ['-e', script],
      timeoutMs: 30_000
    })

    expect(run.code, run.stderr).toBe(0)
    expect(run.stdout).toContain('restored-pipe-output')
  })

  it('runs through the startup helper after clearWindowsStdHandleInheritance loads the addon', () => {
    const loaded = loadWindowsSecurity()
    if ('error' in loaded) {
      throw new Error(`the windows-security addon did not load: ${loaded.error}`)
    }
    expect(loaded.addon.hasNativeExport('withDetachedStdHandles')).toBe(true)
    clearWindowsStdHandleInheritance('win32')

    expect(withDetachedWindowsStdHandles(() => 'ok', 'win32')).toBe('ok')
    expect(() =>
      withDetachedWindowsStdHandles(() => {
        throw new Error('expected failure')
      }, 'win32')
    ).toThrow('expected failure')
  })
})
