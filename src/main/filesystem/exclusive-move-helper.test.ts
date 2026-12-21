import { lstat, mkdtemp, readFile, rm, statfs, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { afterEach, describe, expect, it } from 'vitest'
import { ExclusiveMoveSessionError, openExclusiveMoveSession } from './exclusive-move-helper'
import { nativeFileLockBinaryPath } from './native-file-lock-binary'
import { probeExclusiveMoveCapability } from './exclusive-move-probe'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function makeLocalDiskDir(prefix: string): Promise<string> {
  // Linux rejects tmpfs (often backing /tmp); use the workspace volume on Linux.
  const dir = await mkdtemp(join(process.platform === 'linux' ? process.cwd() : tmpdir(), prefix))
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

describe('exclusive-move native helper (real binary)', () => {
  it('preserves both files on collision and consumes source with same identity on absent target', async () => {
    const root = await makeLocalDiskDir('.orca-exmove-collision-')
    const [lock, src, occ, abs] = ['tx.lock', 'stage.json', 'target.json', 'moved.json'].map((f) =>
      join(root, f)
    )
    const [srcB, occB] = [Buffer.from('{"stage":true}\n'), Buffer.from('{"existing":true}\n')]
    await Promise.all([writeFile(src, srcB), writeFile(occ, occB)])
    const [s0, o0] = await Promise.all([lstat(src, { bigint: true }), lstat(occ, { bigint: true })])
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

  it('defers immediately on busy lock and acquires after release', async () => {
    const root = await makeLocalDiskDir('.orca-exmove-busy-')
    const [lockPath, a, b] = ['tx.lock', 'a', 'b'].map((f) => join(root, f))
    const first = await openExclusiveMoveSession({ lockPath, paths: [a, b] })
    try {
      await expect(openExclusiveMoveSession({ lockPath, paths: [a, b] })).rejects.toMatchObject({
        kind: 'busy'
      })
    } finally {
      await first.close()
    }
    const second = await openExclusiveMoveSession({ lockPath, paths: [a, b] })
    expect(second.held()).toBe(true)
    await second.close()
  })

  it('kills and awaits child exit on command timeout and abort with no orphan', async () => {
    const root = await makeLocalDiskDir('.orca-exmove-timeout-')
    const [lockPath, a, b] = ['tx.lock', 'a', 'b'].map((f) => join(root, f))
    let stalledPid = 0
    const stalled = await openExclusiveMoveSession({
      lockPath,
      paths: [a, b],
      commandTimeoutMs: 150,
      program: process.execPath,
      spawn: (spec) => {
        const c = spawnProcess({
          ...spec,
          program: process.execPath,
          args: [
            '-e',
            "process.stdout.write('ready exclusive-move-v1\\n'); setInterval(() => {}, 60000);"
          ]
        })
        stalledPid = c.pid ?? 0
        return c
      }
    })
    await expect(stalled.move(a, b)).rejects.toMatchObject({ kind: 'timeout' })
    expect([stalled.held(), isPidAlive(stalledPid)]).toEqual([false, false])

    let realPid = 0
    const ac = new AbortController()
    const real = await openExclusiveMoveSession({
      lockPath,
      paths: [a, b],
      signal: ac.signal,
      spawn: (spec) => {
        const c = spawnProcess(spec)
        realPid = c.pid ?? 0
        return c
      }
    })
    ac.abort()
    await real.close()
    expect([real.held(), isPidAlive(realPid)]).toEqual([false, false])
  })

  it('fails closed on invalid args, symlink lock, and old-binary exit 2', async () => {
    const root = await makeLocalDiskDir('.orca-exmove-invalid-')
    const [a, b] = ['a', 'b'].map((f) => join(root, f))
    const lock = join(root, 'tx.lock')
    await expect(
      openExclusiveMoveSession({ lockPath: 'relative.lock', paths: [a, b] })
    ).rejects.toMatchObject({ kind: 'protocol' })
    await expect(openExclusiveMoveSession({ lockPath: lock, paths: [a] })).rejects.toMatchObject({
      kind: 'protocol'
    })
    await expect(
      openExclusiveMoveSession({
        lockPath: lock,
        paths: [a, b],
        program: process.execPath,
        spawn: (spec) =>
          spawnProcess({ ...spec, program: process.execPath, args: ['-e', 'process.exit(2)'] })
      })
    ).rejects.toMatchObject({ kind: 'protocol' })
    if (process.platform !== 'win32') {
      const [target, link] = [join(root, 'real.lock'), join(root, 'sym.lock')]
      await writeFile(target, '')
      await symlink(target, link)
      await expect(
        openExclusiveMoveSession({ lockPath: link, paths: [a, b] })
      ).rejects.toBeInstanceOf(ExclusiveMoveSessionError)
    }
    const s = await openExclusiveMoveSession({ lockPath: join(root, 'ok.lock'), paths: [a, b] })
    try {
      await expect(s.move(a, join(root, 'unregistered'))).rejects.toMatchObject({
        kind: 'protocol'
      })
    } finally {
      await s.close()
    }
  })

  it('probes same-volume exclusive move capability and rejects unsupported targets', async () => {
    const root = await makeLocalDiskDir('.orca-exmove-probe-')
    expect(await nativeFileLockBinaryPath()).toBeTruthy()
    expect(
      await probeExclusiveMoveCapability({ probeParentDir: root, sameVolumeDir: root })
    ).toEqual({ supported: true })
    expect(
      (await probeExclusiveMoveCapability({ probeParentDir: root, program: join(root, 'missing') }))
        .supported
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
        ).toMatchObject({
          supported: false,
          code: 'EXDEV'
        })
      }
      if ((await statfs(tmpdir())).type === 0x01021994) {
        expect(await probeExclusiveMoveCapability({ probeParentDir: tmpdir() })).toMatchObject({
          supported: false,
          code: 'unsupported'
        })
      }
    }
  })
})
