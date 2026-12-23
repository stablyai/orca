import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { openCodePathsShareInstall, parseWslDuplicate } from './opencode-duplicate-install'

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-opencode-dup-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

describe('openCodePathsShareInstall', () => {
  it('recognizes symlinked opencode and opencode2 pointing at one binary', async () => {
    const root = await makeTempDir()
    const targetDir = path.join(root, 'pkg', 'bin')
    const binDir = path.join(root, 'bin')
    await mkdir(targetDir, { recursive: true })
    await mkdir(binDir, { recursive: true })

    const realBin = path.join(targetDir, 'opencode.exe')
    await writeFile(realBin, '#!/bin/sh\necho 2.6.7\n')
    await chmod(realBin, 0o755)
    const opencode = path.join(binDir, 'opencode')
    const opencode2 = path.join(binDir, 'opencode2')
    await symlink(realBin, opencode)
    await symlink(realBin, opencode2)

    expect(await openCodePathsShareInstall(opencode, opencode2)).toBe(true)
  })

  it('recognizes an opencode2 sibling text shim beside opencode', async () => {
    const root = await makeTempDir()
    const binDir = path.join(root, '.opencode', 'bin')
    await mkdir(binDir, { recursive: true })

    const opencode = path.join(binDir, 'opencode')
    const opencode2 = path.join(binDir, 'opencode2')
    await writeFile(opencode, '#!/bin/sh\necho 2.6.7\n')
    await writeFile(opencode2, '#!/bin/sh\nexec "$(dirname "$0")/opencode" "$@"\n')

    expect(await openCodePathsShareInstall(opencode, opencode2)).toBe(true)
  })

  it('does not treat an opencode2 wrapper pointing at another directory as the sibling opencode', async () => {
    const root = await makeTempDir()
    const binDir = path.join(root, 'bin')
    await mkdir(binDir, { recursive: true })

    const opencode = path.join(binDir, 'opencode')
    const opencode2 = path.join(binDir, 'opencode2')
    await writeFile(opencode, '#!/bin/sh\necho 1.18.32\n')
    await writeFile(opencode2, '#!/bin/sh\nexec /opt/opencode2/bin/opencode "$@"\n')

    expect(await openCodePathsShareInstall(opencode, opencode2)).toBe(false)
  })

  it('keeps separate binaries in distinct directories apart', async () => {
    const root = await makeTempDir()
    const v1Dir = path.join(root, 'v1')
    const v2Dir = path.join(root, 'v2')
    await mkdir(v1Dir, { recursive: true })
    await mkdir(v2Dir, { recursive: true })

    const opencode = path.join(v1Dir, 'opencode')
    const opencode2 = path.join(v2Dir, 'opencode2')
    await writeFile(opencode, '#!/bin/sh\necho 1.18.32\n')
    await writeFile(opencode2, '#!/bin/sh\necho 2.6.7\n')

    expect(await openCodePathsShareInstall(opencode, opencode2)).toBe(false)
  })

  it('resolves Windows npm .cmd shims pointing to the same target script', async () => {
    const root = await makeTempDir()
    const pkgDir = path.join(root, 'node_modules', '@opencode', 'cli', 'bin')
    await mkdir(pkgDir, { recursive: true })
    await writeFile(path.join(pkgDir, 'opencode.js'), 'console.log("2.6.7")\n')

    const shimBody = [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      '  SET PATHEXT=%PATHEXT:;.JS;=;%',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.js" %*'
    ].join('\r\n')
    const opencodeCmd = path.join(root, 'opencode.cmd')
    const opencode2Cmd = path.join(root, 'opencode2.cmd')
    await writeFile(opencodeCmd, shimBody)
    await writeFile(opencode2Cmd, shimBody)

    expect(await openCodePathsShareInstall(opencodeCmd, opencode2Cmd, 'win32')).toBe(true)
  })

  it('does not treat multi-tool shim launchers (volta-shim / mise) as the same install by path alone', async () => {
    const root = await makeTempDir()
    const voltaDir = path.join(root, '.volta', 'bin')
    await mkdir(voltaDir, { recursive: true })

    const voltaShim = path.join(voltaDir, 'volta-shim')
    await writeFile(voltaShim, '#!/bin/sh\n')
    const opencode = path.join(voltaDir, 'opencode')
    const opencode2 = path.join(voltaDir, 'opencode2')
    await symlink(voltaShim, opencode)
    await symlink(voltaShim, opencode2)

    expect(await openCodePathsShareInstall(opencode, opencode2)).toBe(false)
  })
})

describe('parseWslDuplicate', () => {
  it('decides shared V2, distinct V1+V2, and shim-launcher rows from WSL probe output', () => {
    const sameV2 = [
      '__ORCA_OPENCODE_DUP__opencode\t/home/u/.npm/bin/opencode\t/home/u/.npm/lib/node_modules/@opencode/cli/bin/opencode\t0\topencode v2.6.7',
      '__ORCA_OPENCODE_DUP__opencode2\t/home/u/.npm/bin/opencode2\t/home/u/.npm/lib/node_modules/@opencode/cli/bin/opencode\t0\topencode v2.6.7'
    ].join('\n')
    expect(parseWslDuplicate(sameV2)).toEqual({ duplicate: true, major: 2 })

    const coInstall = [
      '__ORCA_OPENCODE_DUP__opencode\t/usr/local/bin/opencode\t/usr/local/bin/opencode\t0\t1.18.32',
      '__ORCA_OPENCODE_DUP__opencode2\t/home/u/.opencode/bin/opencode2\t/home/u/.opencode/bin/opencode2\t0\t2.6.7'
    ].join('\n')
    expect(parseWslDuplicate(coInstall)).toEqual({ duplicate: false, major: null })

    // If volta-shim fails to print a version for one alias, do not assume both resolve to one tool.
    const voltaUnresolved = [
      '__ORCA_OPENCODE_DUP__opencode\t/home/u/.volta/bin/opencode\t/home/u/.volta/bin/volta-shim\t0\t',
      '__ORCA_OPENCODE_DUP__opencode2\t/home/u/.volta/bin/opencode2\t/home/u/.volta/bin/volta-shim\t0\t2.6.7'
    ].join('\n')
    expect(parseWslDuplicate(voltaUnresolved)).toEqual({ duplicate: false, major: null })
  })
})
