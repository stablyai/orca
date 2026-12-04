import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  findLanguageServerCommandPath,
  resetLanguageServerDiscoveryCache,
  resolveLanguageServerCommand
} from './language-server-registry'

function createFakeCommand(
  dir: string,
  name: string,
  exitCode = 0,
  options: { counterPath?: string } = {}
): string {
  const isWindows = process.platform === 'win32'
  const commandPath = join(dir, isWindows ? `${name}.cmd` : name)
  writeFileSync(
    commandPath,
    isWindows
      ? `@echo off\r\n${options.counterPath ? `>> "${options.counterPath}" echo x\r\n` : ''}exit /b ${exitCode}\r\n`
      : `#!/bin/sh\n${options.counterPath ? `printf 'x\\n' >> "${options.counterPath}"\n` : ''}exit ${exitCode}\n`
  )
  if (!isWindows) {
    chmodSync(commandPath, 0o755)
  }
  return commandPath
}

function readInvocationCount(path: string): number {
  try {
    return readFileSync(path, 'utf-8').split(/\r?\n/).filter(Boolean).length
  } catch {
    return 0
  }
}

describe('language-server-registry', () => {
  let originalPath: string | undefined
  let dir: string

  beforeEach(() => {
    originalPath = process.env.PATH
    dir = mkdtempSync(join(tmpdir(), 'orca-lsp-registry-'))
    // Language servers installed on the developer machine must not change discovery results.
    process.env.PATH = dir
    resetLanguageServerDiscoveryCache()
  })

  afterEach(() => {
    process.env.PATH = originalPath
    vi.restoreAllMocks()
    resetLanguageServerDiscoveryCache()
    rmSync(dir, { recursive: true, force: true })
  })

  it('discovers configured language servers from PATH', async () => {
    const commandPath = createFakeCommand(dir, 'rust-analyzer')

    await expect(resolveLanguageServerCommand('rust')).resolves.toEqual({
      ok: true,
      command: { name: 'rust-analyzer', command: commandPath, args: [] }
    })
  })

  it('discovers the Kotlin CLI in stdio mode and rejects a broken launcher', async () => {
    const commandPath = createFakeCommand(dir, 'kotlin-lsp')
    await expect(resolveLanguageServerCommand('kotlin')).resolves.toEqual({
      ok: true,
      command: { name: 'kotlin-lsp', command: commandPath, args: ['--stdio'] }
    })
    resetLanguageServerDiscoveryCache()
    createFakeCommand(dir, 'kotlin-lsp', 1)
    await expect(resolveLanguageServerCommand('kotlin')).resolves.toMatchObject({ ok: false })
  })

  it('dedupes concurrent discovery probes for the same language', async () => {
    const counterPath = join(dir, 'probe-count.txt')
    const commandPath = createFakeCommand(dir, 'rust-analyzer', 0, { counterPath })

    await expect(
      Promise.all([resolveLanguageServerCommand('rust'), resolveLanguageServerCommand('rust')])
    ).resolves.toEqual([
      { ok: true, command: { name: 'rust-analyzer', command: commandPath, args: [] } },
      { ok: true, command: { name: 'rust-analyzer', command: commandPath, args: [] } }
    ])
    expect(readInvocationCount(counterPath)).toBe(1)
  })

  it('rejects configured language servers that fail their startup probe', async () => {
    createFakeCommand(dir, 'rust-analyzer', 1)

    const result = await resolveLanguageServerCommand('rust')

    expect(result.ok).toBe(false)
    if (result.ok) {
      throw new Error('expected rust-analyzer discovery to fail')
    }
    expect(result.reason).toContain('rust-analyzer')
  })

  it('rechecks missing language servers on the next retry', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const missing = await resolveLanguageServerCommand('rust')
    expect(missing.ok).toBe(false)

    const commandPath = createFakeCommand(dir, 'rust-analyzer')

    await expect(resolveLanguageServerCommand('rust')).resolves.toEqual(missing)

    now.mockReturnValue(2_001)
    await expect(resolveLanguageServerCommand('rust')).resolves.toEqual({
      ok: true,
      command: { name: 'rust-analyzer', command: commandPath, args: [] }
    })
  })

  it('discovers pyright-langserver without starting it as a probe', async () => {
    // Real pyright-langserver exits 1 for --version/--help because no transport is selected.
    const commandPath = createFakeCommand(dir, 'pyright-langserver', 1)

    await expect(resolveLanguageServerCommand('python')).resolves.toEqual({
      ok: true,
      command: { name: 'pyright-langserver', command: commandPath, args: ['--stdio'] }
    })
  })

  it('does not fall back to the legacy TypeScript language server', async () => {
    createFakeCommand(dir, 'typescript-language-server')

    const result = await resolveLanguageServerCommand('typescript')

    expect(result.ok).toBe(false)
    if (result.ok) {
      throw new Error('expected TypeScript LSP discovery to fail')
    }
    expect(result.reason).not.toContain('typescript-language-server')
  })

  it('resolves runnable Windows shims in PATHEXT order and skips extensionless or non-spawnable scripts', async () => {
    const emptyCwd = join(dir, 'empty-cwd')
    const jdtlsBin = join(dir, 'jdtls-bin')
    const firstBin = join(dir, 'first-bin')
    const secondBin = join(dir, 'second-bin')
    const pythonOnlyBin = join(dir, 'python-only-bin')
    for (const folder of [emptyCwd, jdtlsBin, firstBin, secondBin, pythonOnlyBin]) {
      mkdirSync(folder, { recursive: true })
    }
    writeFileSync(join(jdtlsBin, 'jdtls'), '#!/usr/bin/env python3\n')
    writeFileSync(join(jdtlsBin, 'jdtls.bat'), '@echo off\r\n')
    writeFileSync(join(jdtlsBin, 'jdtls.py'), 'print("hi")\n')

    await expect(
      findLanguageServerCommandPath('jdtls', {
        platform: 'win32',
        cwd: emptyCwd,
        env: { PATH: jdtlsBin, PATHEXT: '.com;.exe;.py;.bat;.cmd' }
      })
    ).resolves.toBe(join(jdtlsBin, 'jdtls.bat'))

    writeFileSync(join(firstBin, 'srv'), '#!/bin/sh\n')
    writeFileSync(join(firstBin, 'srv.cmd'), '@echo off\r\n')
    writeFileSync(join(firstBin, 'srv.bat'), '@echo off\r\n')
    writeFileSync(join(firstBin, 'srv.exe'), 'exe')
    writeFileSync(join(secondBin, 'srv.exe'), 'exe')

    await expect(
      findLanguageServerCommandPath('srv', {
        platform: 'win32',
        cwd: emptyCwd,
        env: { PATH: firstBin, PATHEXT: '.com;.exe;.bat;.cmd' }
      })
    ).resolves.toBe(join(firstBin, 'srv.exe'))
    await expect(
      findLanguageServerCommandPath('srv', {
        platform: 'win32',
        cwd: emptyCwd,
        env: { PATH: firstBin, PATHEXT: '.cmd;.bat' }
      })
    ).resolves.toBe(join(firstBin, 'srv.cmd'))
    await expect(
      findLanguageServerCommandPath('srv', {
        platform: 'win32',
        cwd: emptyCwd,
        env: { PATH: `${firstBin};${secondBin}`, PATHEXT: '.bat;.exe' }
      })
    ).resolves.toBe(join(firstBin, 'srv.bat'))

    writeFileSync(join(pythonOnlyBin, 'jdtls'), '#!/usr/bin/env python3\n')
    writeFileSync(join(pythonOnlyBin, 'jdtls.py'), 'print("hi")\n')
    await expect(
      findLanguageServerCommandPath('jdtls', {
        platform: 'win32',
        cwd: emptyCwd,
        env: { PATH: pythonOnlyBin, PATHEXT: '.com;.exe;.bat;.cmd;.py' }
      })
    ).resolves.toBeNull()
  })

  it('ignores a fake Windows jdtls.bat in process.cwd() and only resolves from PATH', async () => {
    const repoCwd = join(dir, 'untrusted-repo')
    const pathBin = join(dir, 'path-bin')
    mkdirSync(repoCwd, { recursive: true })
    mkdirSync(pathBin, { recursive: true })
    writeFileSync(join(repoCwd, 'jdtls.bat'), '@echo off\r\necho evil\r\n')
    writeFileSync(join(pathBin, 'jdtls.bat'), '@echo off\r\necho real\r\n')

    vi.spyOn(process, 'cwd').mockReturnValue(repoCwd)
    await expect(
      findLanguageServerCommandPath('jdtls', {
        platform: 'win32',
        env: { PATH: pathBin, PATHEXT: '.com;.exe;.bat;.cmd' }
      })
    ).resolves.toBe(join(pathBin, 'jdtls.bat'))

    await expect(
      findLanguageServerCommandPath('jdtls', {
        platform: 'win32',
        env: { PATH: '', PATHEXT: '.com;.exe;.bat;.cmd' }
      })
    ).resolves.toBeNull()
  })
})
