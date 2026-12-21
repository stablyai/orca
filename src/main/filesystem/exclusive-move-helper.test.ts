import { mkdirSync, promises as fsPromises, writeFileSync } from 'node:fs'
import { lstat, mkdtemp, readFile, rm, statfs, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExclusiveMoveSessionError, openExclusiveMoveSession } from './exclusive-move-helper'
import { nativeFileLockBinaryPath } from './native-file-lock-binary'
import { probeExclusiveMoveCapability } from './exclusive-move-probe'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function makeTempDir(prefix: string, localDisk = false): Promise<string> {
  // Linux rejects tmpfs (often backing /tmp); use the workspace volume for native disk tests.
  const base = localDisk && process.platform === 'linux' ? process.cwd() : tmpdir()
  const dir = await mkdtemp(join(base, prefix))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const spawnNode = (code: string) =>
  spawnProcess({
    program: process.execPath,
    args: ['-e', code],
    stdio: 'pipe',
    detached: process.platform !== 'win32'
  })

describe('exclusive-move helper protocol & probe (unit)', () => {
  it('rejects invalid args, lockPath in paths, and old-binary exit 2', async () => {
    const root = await makeTempDir('orca-exmove-args-')
    const [lock, a, b] = ['tx.lock', 'a', 'b'].map((f) => join(root, f))
    await expect(
      openExclusiveMoveSession({
        lockPath: 'relative.lock',
        paths: [a, b],
        program: process.execPath
      })
    ).rejects.toMatchObject({ kind: 'protocol' })
    await expect(
      openExclusiveMoveSession({ lockPath: lock, paths: [a], program: process.execPath })
    ).rejects.toMatchObject({ kind: 'protocol' })
    await expect(
      openExclusiveMoveSession({ lockPath: lock, paths: [lock, b], program: process.execPath })
    ).rejects.toMatchObject({ kind: 'protocol' })
    await expect(
      openExclusiveMoveSession({
        lockPath: lock,
        paths: [a, b],
        program: process.execPath,
        spawn: (spec) =>
          spawnProcess({ ...spec, program: process.execPath, args: ['-e', 'process.exit(2)'] })
      })
    ).rejects.toMatchObject({ kind: 'protocol' })
  })

  it('kills stalled child on timeout without startup race and leaves no orphan', async () => {
    const root = await makeTempDir('orca-exmove-timeout-')
    const [lockPath, a, b] = ['tx.lock', 'a', 'b'].map((f) => join(root, f))
    const booted = spawnProcess({
      program: process.execPath,
      args: ['-e', "process.stdout.write('boot\\n'); setInterval(() => {}, 60000);"],
      stdio: 'pipe',
      detached: process.platform !== 'win32'
    })
    cleanups.push(() => {
      if (booted.pid && isPidAlive(booted.pid)) {
        booted.kill('SIGKILL')
      }
    })
    await new Promise<void>((resolve, reject) => {
      booted.once('error', reject)
      booted.stdout.once('data', () => resolve())
    })
    const stalled = await openExclusiveMoveSession({
      lockPath,
      paths: [a, b],
      commandTimeoutMs: 150,
      program: process.execPath,
      spawn: () => {
        queueMicrotask(() => booted.stdout.emit('data', Buffer.from('ready exclusive-move-v1\n')))
        return booted
      }
    })
    await expect(stalled.move(a, b)).rejects.toMatchObject({ kind: 'timeout' })
    expect([stalled.held(), isPidAlive(booted.pid ?? 0)]).toEqual([false, false])
  })

  it('rejects unsolicited partial tail, >256-char complete line, and pipe errors', async () => {
    const root = await makeTempDir('orca-exmove-proto-')
    const [lockPath, a, b] = ['tx.lock', 'a', 'b'].map((f) => join(root, f))
    // 1. Unsolicited partial tail right after ready in one chunk.
    await expect(
      openExclusiveMoveSession({
        lockPath,
        paths: [a, b],
        program: process.execPath,
        spawn: () =>
          spawnNode(
            "process.stdout.write('ready exclusive-move-v1\\no'); setInterval(() => {}, 60000);"
          )
      })
    ).rejects.toMatchObject({ kind: 'protocol' })

    // 2. Single chunk containing complete >256-char error line.
    const s2 = await openExclusiveMoveSession({
      lockPath,
      paths: [a, b],
      program: process.execPath,
      spawn: () =>
        spawnNode(
          "process.stdout.write('ready exclusive-move-v1\\n'); process.stdin.once('data', () => process.stdout.write('err other ' + 'X'.repeat(1000) + '\\n')); setInterval(() => {}, 60000);"
        )
    })
    await expect(s2.move(a, b)).rejects.toMatchObject({ kind: 'protocol' })
    expect(s2.held()).toBe(false)

    // 3. Idle stdout pipe error marks session closed and awaits child exit.
    let c3: ReturnType<typeof spawnNode> | undefined
    const s3 = await openExclusiveMoveSession({
      lockPath,
      paths: [a, b],
      program: process.execPath,
      spawn: () => {
        c3 = spawnNode(
          "process.stdout.write('ready exclusive-move-v1\\n'); setInterval(() => {}, 60000);"
        )
        return c3
      }
    })
    expect(s3.held()).toBe(true)
    c3!.stdout.emit('error', new Error('broken stdout'))
    expect(s3.held()).toBe(false)
    await expect(s3.move(a, b)).rejects.toMatchObject({ kind: 'protocol' })
    await s3.close()
    expect(isPidAlive(c3!.pid ?? 0)).toBe(false)
  })

  it('preserves pre-existing EEXIST probe dir sentinel and reports cleanup failure', async () => {
    const root = await makeTempDir('orca-exmove-probe-unit-')
    const realMkdir = fsPromises.mkdir.bind(fsPromises)
    let targetDir = ''
    vi.spyOn(fsPromises, 'mkdir').mockImplementationOnce(async (p, opts) => {
      targetDir = String(p)
      mkdirSync(targetDir, { mode: 0o700 })
      writeFileSync(join(targetDir, 'sentinel.txt'), 'keep-me')
      return realMkdir(p, opts)
    })
    expect(await probeExclusiveMoveCapability({ probeParentDir: root })).toMatchObject({
      supported: false,
      code: 'EEXIST'
    })
    expect(await readFile(join(targetDir, 'sentinel.txt'), 'utf8')).toBe('keep-me')

    // Cleanup failure (e.g., ENOTEMPTY on rmdir) must not be swallowed.
    vi.spyOn(fsPromises, 'rmdir').mockRejectedValueOnce(
      Object.assign(new Error('not empty'), { code: 'ENOTEMPTY' })
    )
    const probeRes = await probeExclusiveMoveCapability({
      probeParentDir: root,
      program: process.execPath,
      spawn: () =>
        spawnNode(
          "process.stdout.write('ready exclusive-move-v1\\n'); process.stdin.on('data', () => process.stdout.write('err other EIO\\n'));"
        )
    })
    expect(probeRes).toMatchObject({ supported: false, reason: expect.stringContaining('cleanup') })
  })
})

describe.skipIf(process.env.ORCA_JOURNAL_NATIVE_LOCK_TEST !== '1')(
  'exclusive-move native helper (real binary)',
  () => {
    it('preserves both files on collision and consumes source with same identity on absent target', async () => {
      const root = await makeTempDir('.orca-exmove-collision-', true)
      const [lock, src, occ, abs] = ['tx.lock', 'stage.json', 'target.json', 'moved.json'].map(
        (f) => join(root, f)
      )
      const [srcB, occB] = [Buffer.from('{"stage":true}\n'), Buffer.from('{"existing":true}\n')]
      await Promise.all([writeFile(src, srcB), writeFile(occ, occB)])
      const [s0, o0] = await Promise.all([
        lstat(src, { bigint: true }),
        lstat(occ, { bigint: true })
      ])
      const s = await openExclusiveMoveSession({ lockPath: lock, paths: [src, occ, abs] })
      try {
        expect(s.held()).toBe(true)
        expect(await s.move(src, occ)).toEqual({ ok: false, kind: 'occupied', code: 'EEXIST' })
        const [s1, o1] = await Promise.all([
          lstat(src, { bigint: true }),
          lstat(occ, { bigint: true })
        ])
        expect([s1.dev, s1.ino, o1.dev, o1.ino]).toEqual([s0.dev, s0.ino, o0.dev, o0.ino])
        expect([await readFile(src), await readFile(occ)]).toEqual([srcB, occB])
        expect(await s.move(src, abs)).toEqual({ ok: true })
        await expect(lstat(src)).rejects.toThrow()
        const m = await lstat(abs, { bigint: true })
        expect([m.dev, m.ino, await readFile(abs)]).toEqual([s0.dev, s0.ino, srcB])
      } finally {
        await s.close()
      }
      expect([s.held(), (await lstat(lock)).isFile()]).toEqual([false, true])
    })

    it('defers on busy lock, acquires after release, and kills on abort with no orphan', async () => {
      const root = await makeTempDir('.orca-exmove-busy-', true)
      const [lockPath, a, b] = ['tx.lock', 'a', 'b'].map((f) => join(root, f))
      const first = await openExclusiveMoveSession({ lockPath, paths: [a, b] })
      try {
        await expect(openExclusiveMoveSession({ lockPath, paths: [a, b] })).rejects.toMatchObject({
          kind: 'busy'
        })
      } finally {
        await first.close()
      }
      let realPid = 0
      const ac = new AbortController()
      const second = await openExclusiveMoveSession({
        lockPath,
        paths: [a, b],
        signal: ac.signal,
        spawn: (spec) => {
          const c = spawnProcess(spec)
          realPid = c.pid ?? 0
          return c
        }
      })
      expect(second.held()).toBe(true)
      ac.abort()
      await second.close()
      expect([second.held(), isPidAlive(realPid)]).toEqual([false, false])
    })

    it('rejects moving live lock (direct & aliased) and blocks a second concurrent owner', async () => {
      const root = await makeTempDir('.orca-exmove-selflock-', true)
      const bin = await nativeFileLockBinaryPath()
      const [lock, moved, a, b] = ['lock', 'moved', 'a', 'b'].map((f) => join(root, f))
      const raw = spawnProcess({
        program: bin,
        args: ['--exclusive-move-v1', lock, lock, moved],
        stdio: 'pipe'
      })
      const exited = new Promise<void>((res) => raw.once('close', () => res()))
      cleanups.push(async () => {
        raw.stdin.end()
        await exited
      })
      let out = ''
      const nextLine = () =>
        new Promise<string>((resolve) => {
          const onData = (c: Buffer) => {
            out += c.toString('utf8')
            const i = out.indexOf('\n')
            if (i !== -1) {
              raw.stdout.off('data', onData)
              const line = out.slice(0, i).replace(/\r$/, '')
              out = out.slice(i + 1)
              resolve(line)
            }
          }
          raw.stdout.on('data', onData)
        })
      expect(await nextLine()).toBe('ready exclusive-move-v1')
      const replyPromise = nextLine()
      raw.stdin.write('move 0 1\n')
      expect(await replyPromise).toBe('err other EINVAL')
      expect((await lstat(lock)).isFile()).toBe(true)
      await expect(lstat(moved)).rejects.toThrow()
      // First owner still holds lock: second concurrent owner must fail busy!
      await expect(
        openExclusiveMoveSession({ lockPath: lock, paths: [a, b] })
      ).rejects.toMatchObject({
        kind: 'busy'
      })
      raw.stdin.end()
      await exited

      // Also reject moving via symlinked parent alias on POSIX.
      if (process.platform !== 'win32') {
        const aliasDir = join(root, 'alias-dir')
        await symlink(root, aliasDir)
        const s = await openExclusiveMoveSession({
          lockPath: lock,
          paths: [join(aliasDir, 'lock'), moved]
        })
        try {
          expect(await s.move(join(aliasDir, 'lock'), moved)).toEqual({
            ok: false,
            kind: 'other',
            code: 'EINVAL'
          })
          await expect(
            openExclusiveMoveSession({ lockPath: lock, paths: [a, b] })
          ).rejects.toMatchObject({
            kind: 'busy'
          })
        } finally {
          await s.close()
        }
      }
    })

    it('rejects cross-volume/tmpfs operands even with a local-disk lock, symlink locks, and probes capability', async () => {
      const root = await makeTempDir('.orca-exmove-probe-', true)
      const [a, b] = ['a', 'b'].map((f) => join(root, f))
      if (process.platform !== 'win32') {
        const [target, link] = [join(root, 'real.lock'), join(root, 'sym.lock')]
        await writeFile(target, '')
        await symlink(target, link)
        await expect(
          openExclusiveMoveSession({ lockPath: link, paths: [a, b] })
        ).rejects.toBeInstanceOf(ExclusiveMoveSessionError)
      }
      if (process.platform === 'linux') {
        const shmStat = await statfs('/dev/shm').catch(() => null)
        if (shmStat?.type === 0x01021994) {
          const shmDir = await mkdtemp(join('/dev/shm', 'orca-exmove-shm-'))
          cleanups.push(() => rm(shmDir, { recursive: true, force: true }))
          const [shmA, shmB] = [join(shmDir, 'a'), join(shmDir, 'b')]
          await writeFile(shmA, 'tmpfs-bytes')
          const s = await openExclusiveMoveSession({
            lockPath: join(root, 'disk.lock'),
            paths: [shmA, shmB]
          })
          try {
            expect(await s.move(shmA, shmB)).toEqual({
              ok: false,
              kind: 'unsupported',
              code: 'EXDEV'
            })
            expect(await readFile(shmA, 'utf8')).toBe('tmpfs-bytes')
            await expect(lstat(shmB)).rejects.toThrow()
          } finally {
            await s.close()
          }
        }
      }
      expect(
        await probeExclusiveMoveCapability({ probeParentDir: root, sameVolumeDir: root })
      ).toEqual({
        supported: true
      })
      expect(
        (
          await probeExclusiveMoveCapability({
            probeParentDir: root,
            program: join(root, 'missing')
          })
        ).supported
      ).toBe(false)
      if (process.platform !== 'win32') {
        const linkDir = join(root, 'sym-dir')
        await symlink(root, linkDir)
        expect((await probeExclusiveMoveCapability({ probeParentDir: linkDir })).supported).toBe(
          false
        )
      }
      if (process.platform === 'linux') {
        const [rSt, tSt] = await Promise.all([
          lstat(root, { bigint: true }),
          lstat(tmpdir(), { bigint: true })
        ])
        if (rSt.dev !== tSt.dev) {
          expect(
            await probeExclusiveMoveCapability({ probeParentDir: root, sameVolumeDir: tmpdir() })
          ).toMatchObject({ supported: false, code: 'EXDEV' })
        }
        if ((await statfs(tmpdir())).type === 0x01021994) {
          expect(await probeExclusiveMoveCapability({ probeParentDir: tmpdir() })).toMatchObject({
            supported: false,
            code: 'unsupported'
          })
        }
      }
    })
  }
)
