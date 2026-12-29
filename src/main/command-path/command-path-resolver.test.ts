import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { resolveCliCommandAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'

// Exercise Windows filename folding through source listings on case-sensitive hosts.
vi.mock('./command-path-directory-worker-client', async () => ({
  readDetectionDirectoryViaWorker: vi.fn(
    (await import('./command-path-directory')).readDetectionDirectory
  )
}))
import {
  findCommandsOnLocalPath,
  isCommandOnLocalPath,
  resolveCommandOnLocalPath
} from './command-path-resolver'

describe('isCommandOnLocalPath', () => {
  // POSIX semantics: executable bit + absolute-only + symlink follow.
  describe.skipIf(process.platform === 'win32')('posix', () => {
    let dir = ''
    beforeAll(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'cmd-resolver-posix-'))
      await writeFile(path.join(dir, 'runme'), '#!/bin/sh\n')
      await chmod(path.join(dir, 'runme'), 0o755)
      await writeFile(path.join(dir, 'plain'), 'not executable\n')
      await chmod(path.join(dir, 'plain'), 0o644)
      await mkdir(path.join(dir, 'adir'))
      await symlink(path.join(dir, 'runme'), path.join(dir, 'linkme'))
    })
    afterAll(async () => {
      await rm(dir, { recursive: true, force: true })
    })

    it('rejects a match reached via a relative PATH entry (absolute-only gate)', async () => {
      await expect(
        isCommandOnLocalPath('runme', { platform: 'linux', env: { PATH: '.' }, cwd: dir })
      ).resolves.toBe(false)
    })
  })
})

describe('win32 PATH lookup', () => {
  let root = ''
  let emptyCwd = ''
  let quotedBin = ''
  let dotBin = ''
  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'cmd-resolver-win32-'))
    emptyCwd = path.join(root, 'empty-cwd')
    quotedBin = path.join(root, 'bin with spaces')
    dotBin = path.join(root, 'node_modules', '.bin')
    await Promise.all([
      mkdir(emptyCwd, { recursive: true }),
      mkdir(quotedBin, { recursive: true }),
      mkdir(dotBin, { recursive: true })
    ])
    await Promise.all([
      writeFile(path.join(quotedBin, 'tool'), '#!/bin/sh\n'),
      writeFile(path.join(quotedBin, 'tool.cmd'), '@echo off\r\n'),
      writeFile(path.join(quotedBin, 'format.v1'), '#!/bin/sh\n'),
      writeFile(path.join(quotedBin, 'format.v1.cmd'), '@echo off\r\n'),
      writeFile(path.join(dotBin, 'prettier'), '#!/bin/sh\n'),
      writeFile(path.join(dotBin, 'prettier.cmd'), '@echo off\r\n')
    ])
  })
  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('resolves commands from quoted Windows PATH entries in single and batch lookups', async () => {
    const options = {
      platform: 'win32' as const,
      cwd: emptyCwd,
      env: { PATH: `"${quotedBin}"`, PATHEXT: '.EXE;.cmd' }
    }
    await expect(resolveCommandOnLocalPath('tool', options)).resolves.toBe(
      path.join(quotedBin, 'tool.cmd')
    )
    await expect(findCommandsOnLocalPath(['tool'], options)).resolves.toEqual(new Set(['tool']))
  })

  it("never takes VS Code's copilot shim for an installed Copilot CLI", async () => {
    const shimBin = path.join(root, 'copilot-shim')
    const realBin = path.join(root, 'copilot-cli')
    await Promise.all([mkdir(shimBin), mkdir(realBin)])
    await writeFile(path.join(shimBin, 'copilot.exe'), '')
    await writeFile(path.join(realBin, 'copilot.exe'), '')
    const detect = (PATH: string) =>
      findCommandsOnLocalPath(['copilot'], { platform: 'win32', env: { PATH, PATHEXT: '.EXE' } })
    const launch = (pathEnv: string) =>
      resolveCliCommandAsync('copilot', { platform: 'win32', homePath: emptyCwd, pathEnv })

    await expect(detect(shimBin)).resolves.toEqual(new Set())
    await expect(launch(shimBin)).resolves.toBe('copilot')
    await expect(detect(`${shimBin};${realBin}`)).resolves.toEqual(new Set(['copilot']))
    await expect(launch(`${shimBin};${realBin}`)).resolves.toBe(path.join(realBin, 'copilot.exe'))
  })

  it('never resolves bare commands from cwd ahead of or outside PATH', async () => {
    const repoCwd = path.join(root, 'repo-cwd')
    await mkdir(repoCwd, { recursive: true })
    await writeFile(path.join(repoCwd, 'tool.cmd'), '@echo off\r\n')
    await writeFile(path.join(repoCwd, 'planted.cmd'), '@echo off\r\n')

    const withPath = {
      platform: 'win32' as const,
      cwd: repoCwd,
      env: { PATH: quotedBin, PATHEXT: '.EXE;.cmd' }
    }
    await expect(resolveCommandOnLocalPath('tool', withPath)).resolves.toBe(
      path.join(quotedBin, 'tool.cmd')
    )
    await expect(resolveCommandOnLocalPath('planted', withPath)).resolves.toBeNull()
    await expect(findCommandsOnLocalPath(['planted'], withPath)).resolves.toEqual(new Set())
  })
})
