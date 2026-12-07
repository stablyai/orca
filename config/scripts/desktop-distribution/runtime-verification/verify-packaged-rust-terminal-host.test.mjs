import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  verifyPackagedRustTerminalHostBoots
} = require('./verify-packaged-rust-terminal-host.cjs')

describe('verifyPackagedRustTerminalHostBoots', () => {
  let resourcesDir

  afterEach(() => {
    if (resourcesDir) {
      rmSync(resourcesDir, { recursive: true, force: true })
      resourcesDir = undefined
    }
  })

  it('passes when the packaged binary prints a valid version banner', () => {
    resourcesDir = mkdtempSync(join(tmpdir(), 'orca-rust-host-verify-'))
    const binName = process.platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
    const binPath = join(resourcesDir, 'bin', binName)
    mkdirSync(join(resourcesDir, 'bin'), { recursive: true })
    writeFileSync(binPath, 'stub')

    const calls = []
    verifyPackagedRustTerminalHostBoots(resourcesDir, {
      platform: process.platform,
      arch: process.arch,
      required: true,
      run: (cmd, args) => {
        calls.push([cmd, ...args])
        return { status: 0, stdout: 'orca-terminal-host 0.1.0\n', stderr: '' }
      }
    })
    expect(calls).toEqual([[binPath, '--version']])
  })

  it('throws when the packaged binary is missing or exits with bad output', () => {
    resourcesDir = mkdtempSync(join(tmpdir(), 'orca-rust-host-verify-'))
    expect(() =>
      verifyPackagedRustTerminalHostBoots(resourcesDir, {
        platform: process.platform,
        arch: process.arch,
        required: true
      })
    ).toThrow(/missing packaged binary/)

    const binName = process.platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
    mkdirSync(join(resourcesDir, 'bin'), { recursive: true })
    writeFileSync(join(resourcesDir, 'bin', binName), 'stub')

    expect(() =>
      verifyPackagedRustTerminalHostBoots(resourcesDir, {
        platform: process.platform,
        arch: process.arch,
        required: true,
        run: () => ({ status: 1, stdout: '', stderr: 'bad exec' })
      })
    ).toThrow(/exited with status 1: bad exec/)

    expect(() =>
      verifyPackagedRustTerminalHostBoots(resourcesDir, {
        platform: process.platform,
        arch: process.arch,
        required: true,
        run: () => ({ status: 0, stdout: 'something-else\n', stderr: '' })
      })
    ).toThrow(/unexpected --version output/)
  })

  it('skips foreign targets when optional and throws when required', () => {
    resourcesDir = mkdtempSync(join(tmpdir(), 'orca-rust-host-verify-'))
    const foreignPlatform = process.platform === 'win32' ? 'linux' : 'win32'
    const binName = foreignPlatform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
    mkdirSync(join(resourcesDir, 'bin'), { recursive: true })
    writeFileSync(join(resourcesDir, 'bin', binName), 'stub')

    expect(() =>
      verifyPackagedRustTerminalHostBoots(resourcesDir, {
        platform: foreignPlatform,
        arch: 'arm64',
        required: false
      })
    ).not.toThrow()

    expect(() =>
      verifyPackagedRustTerminalHostBoots(resourcesDir, {
        platform: foreignPlatform,
        arch: 'arm64',
        required: true
      })
    ).toThrow(/cannot run on this/)
  })

  it('treats darwin target as foreign on a non-darwin host even when arch matches', () => {
    resourcesDir = mkdtempSync(join(tmpdir(), 'orca-rust-host-verify-'))
    mkdirSync(join(resourcesDir, 'bin'), { recursive: true })
    writeFileSync(join(resourcesDir, 'bin', 'orca-terminal-host'), 'stub')

    let invoked = false
    expect(() =>
      verifyPackagedRustTerminalHostBoots(resourcesDir, {
        platform: 'darwin',
        arch: process.arch,
        hostPlatform: 'linux',
        hostArch: process.arch,
        required: false,
        run: () => {
          invoked = true
          return { status: 0, stdout: 'orca-terminal-host 0.1.0\n', stderr: '' }
        }
      })
    ).not.toThrow()
    expect(invoked).toBe(false)

    expect(() =>
      verifyPackagedRustTerminalHostBoots(resourcesDir, {
        platform: 'darwin',
        arch: process.arch,
        hostPlatform: 'linux',
        hostArch: process.arch,
        required: true
      })
    ).toThrow(/cannot run on this linux\//)
  })
})
