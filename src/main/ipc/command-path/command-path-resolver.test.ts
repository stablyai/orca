import type * as FsPromises from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// Exercise Windows filename folding through source listings on case-sensitive hosts.
vi.mock('./command-path-directory-worker-client', async () => ({
  readDetectionDirectoryViaWorker: vi.fn(
    (await import('./command-path-directory')).readDetectionDirectory
  )
}))
// Reads on a dead network mount never answer, and four of them hold every filesystem thread.
const DEAD_MOUNT = '/mnt/dead-mount'
const SLOW_FOLDER = 'spun-down-disk'
const slowAnswer = vi.hoisted(() => Promise.withResolvers<void>())
vi.mock('node:fs/promises', async (importActual) => {
  const actual = await importActual<typeof FsPromises>()
  let stuck = 0
  return {
    ...actual,
    stat: async (target: string) => {
      if (target.includes(SLOW_FOLDER)) {
        await slowAnswer.promise
      }
      stuck += target.startsWith(DEAD_MOUNT) ? 1 : 0
      return stuck >= 4 || target.startsWith(DEAD_MOUNT)
        ? new Promise(() => {})
        : actual.stat(target)
    }
  }
})
import {
  resolveCliCommandAsync,
  withCliCommandLookupPass
} from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  isRunnableCommandAsync,
  type SilentFolderGuard
} from '../../../shared/shell/command-resolution/cli-fs-reads'
import { createSilentFolderGuard } from './command-path-reads'
import {
  findCommandsOnLocalPath,
  isCommandOnLocalPath,
  resolveCommandOnLocalPath,
  type ResolveCommandOptions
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

    it('rejects a non-executable file on PATH', async () => {
      await expect(
        isCommandOnLocalPath('plain', { platform: 'linux', env: { PATH: dir } })
      ).resolves.toBe(false)
    })

    it('rejects a directory whose name matches the command', async () => {
      await expect(
        isCommandOnLocalPath('adir', { platform: 'linux', env: { PATH: dir } })
      ).resolves.toBe(false)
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

  it('keeps single quotes in Windows PATH entries literal', async () => {
    const options = {
      platform: 'win32' as const,
      cwd: emptyCwd,
      env: { PATH: `'${quotedBin}'`, PATHEXT: '.EXE;.cmd' }
    }
    await expect(resolveCommandOnLocalPath('tool', options)).resolves.toBeNull()
    await expect(findCommandsOnLocalPath(['tool'], options)).resolves.toEqual(new Set())
  })

  it('ignores dots in parent directories so path-qualified lookups do not match POSIX siblings', async () => {
    const target = path.join(dotBin, 'prettier')
    await expect(
      resolveCommandOnLocalPath(target, {
        platform: 'win32',
        cwd: emptyCwd,
        env: { PATH: '', PATHEXT: '.EXE;.cmd' }
      })
    ).resolves.toBe(`${target}.cmd`)
  })

  it('keeps the exact-name-first match for dotted basenames', async () => {
    await expect(
      resolveCommandOnLocalPath('format.v1', {
        platform: 'win32',
        cwd: emptyCwd,
        env: { PATH: quotedBin, PATHEXT: '.EXE;.cmd' }
      })
    ).resolves.toBe(path.join(quotedBin, 'format.v1'))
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

// #54120: agents on answering folders are listed; the silent mount costs one wait, not every lookup.
describe.skipIf(process.platform === 'win32')('findCommandsOnLocalPath silent PATH entries', () => {
  let answering = ''
  beforeAll(async () => {
    answering = await mkdtemp(path.join(tmpdir(), 'cmd-batch-answering-'))
    await writeFile(path.join(answering, 'pi'), '#!/bin/sh\n')
    await chmod(path.join(answering, 'pi'), 0o755)
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  afterAll(async () => {
    await rm(answering, { recursive: true, force: true })
  })

  it('finds commands past folders that never answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const pathEnv = [...['a', 'b', 'c', 'd'].map((dir) => `${DEAD_MOUNT}/${dir}`), answering].join(
      ':'
    )
    const lookUp = () =>
      findCommandsOnLocalPath(['pi', 'claude'], {
        platform: 'linux',
        silentFolders: createSilentFolderGuard(),
        env: { PATH: pathEnv }
      })
    // The chat roster checks every agent at once, on the same threads.
    const guard = createSilentFolderGuard()
    const roster = withCliCommandLookupPass(
      () =>
        Promise.all(
          ['claude', 'codex', 'droid', 'goose', 'pi'].map((command) =>
            resolveCliCommandAsync(command, {
              platform: 'linux',
              pathEnv,
              installDirAllowed: () => false
            })
          )
        ),
      guard
    )

    const first = lookUp()
    for (let second = 0; second < 30; second += 1) {
      // The answering folder's reads are real; a fake second never passes without one finishing.
      await readdir(answering)
      await vi.advanceTimersByTimeAsync(1_000)
    }
    await expect(first).resolves.toEqual(new Set(['pi']))
    await expect(roster).resolves.toEqual([
      'claude',
      'codex',
      'droid',
      'goose',
      path.join(answering, 'pi')
    ])
    expect(guard.sawSilence).toBe(true)
    await expect(lookUp()).resolves.toEqual(new Set(['pi']))
  })

  it("ends only the aborted caller's wait on a shared read", async () => {
    const answer = Promise.withResolvers<boolean>()
    const shared: SilentFolderGuard = { read: () => answer.promise, sawSilence: false }
    const abort = new AbortController()
    const stopped = isRunnableCommandAsync('linux', '/mnt/slow/pi', {
      silentFolders: shared,
      signal: abort.signal
    })
    const other = isRunnableCommandAsync('linux', '/mnt/slow/pi', { silentFolders: shared })
    abort.abort(new Error('stopped'))
    await expect(stopped).rejects.toThrow('stopped')
    answer.resolve(true)
    await expect(other).resolves.toBe(true)
  })
})

describe.skipIf(process.platform === 'win32')('PATH lookups on a slow folder', () => {
  let root = ''
  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'cmd-slow-'))
    await mkdir(path.join(root, SLOW_FOLDER))
    await writeFile(path.join(root, SLOW_FOLDER, 'git'), '#!/bin/sh\n', { mode: 0o755 })
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('waits for the answer instead of calling git missing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const options: ResolveCommandOptions = {
      platform: 'linux',
      env: { PATH: path.join(root, SLOW_FOLDER) }
    }
    const single = isCommandOnLocalPath('git', options)
    const batch = findCommandsOnLocalPath(['git'], options)
    await vi.advanceTimersByTimeAsync(60_000)
    slowAnswer.resolve()
    await expect(single).resolves.toBe(true)
    await expect(batch).resolves.toEqual(new Set(['git']))
  })
})

// An execute-only directory cannot be listed, but stat on known names still works.
describe.skipIf(process.platform === 'win32')(
  'findCommandsOnLocalPath unreadable PATH entry',
  () => {
    let locked = ''
    beforeAll(async () => {
      locked = await mkdtemp(path.join(tmpdir(), 'cmd-batch-locked-'))
      await writeFile(path.join(locked, 'runme'), '#!/bin/sh\n')
      await chmod(path.join(locked, 'runme'), 0o755)
      await chmod(locked, 0o111)
    })
    afterAll(async () => {
      await chmod(locked, 0o755)
      await rm(locked, { recursive: true, force: true })
    })

    it('probes known names directly when directory listing is denied', async ({ skip }) => {
      const error = await readdir(locked).then(
        () => null,
        (error: unknown) => error
      )
      if (error === null) {
        skip()
        return
      }
      expect(error).toMatchObject({ code: 'EACCES' })
      await expect(
        findCommandsOnLocalPath(['runme', 'missing-a', 'missing-b', 'missing-c', 'missing-d'], {
          platform: 'linux',
          env: { PATH: locked }
        })
      ).resolves.toEqual(new Set(['runme']))
    })
  }
)
