import { ChildProcess } from 'node:child_process'
import { getEventListeners } from 'node:events'
import { mkdirSync, promises as fsPromises, writeFileSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rm, statfs, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { spawnProcess } from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExclusiveMoveSessionError, openExclusiveMoveSession } from './exclusive-move-helper'
import { nativeFileLockBinaryPath } from './native-file-lock-binary'
import { probeExclusiveMoveCapability } from './exclusive-move-probe'

const open = openExclusiveMoveSession
const probe = probeExclusiveMoveCapability
const isPosix = process.platform !== 'win32'
const node = process.execPath
const at = (r: string, ...fs: string[]) => fs.map((f) => join(r, f))
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function makeTempDir(prefix: string, localDisk = false): Promise<string> {
  // Linux rejects tmpfs (often backing /tmp); use the workspace volume for native disk tests.
  const dir = await mkdtemp(
    join(localDisk && process.platform === 'linux' ? process.cwd() : tmpdir(), prefix)
  )
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const isPidAlive = (pid: number): boolean => {
  try {
    return (process.kill(pid, 0), true)
  } catch {
    return false
  }
}

const spawnNode = (code: string) => {
  const c = spawnProcess({ program: node, args: ['-e', code], stdio: 'pipe', detached: isPosix })
  cleanups.push(() => void (c.pid && isPidAlive(c.pid) && c.kill('SIGKILL')))
  return c
}

type PT = PassThrough
class FakeChild extends ChildProcess {
  override readonly stdin = new PassThrough()
  override readonly stdout = new PassThrough()
  override readonly stderr = new PassThrough()
  override readonly stdio: [PT, PT, PT, null, null]
  killedByTest = false
  writes: string[] = []
  constructor(
    private autoClose = true,
    autoReady = true
  ) {
    super()
    this.stdio = [this.stdin, this.stdout, this.stderr, null, null]
    this.stdin.on('data', (d: Buffer) => this.writes.push(d.toString('utf8')))
    void (autoReady && queueMicrotask(() => this.stdout.write('ready exclusive-move-v1\n')))
  }
  override kill(): boolean {
    this.killedByTest = true
    void (this.autoClose && queueMicrotask(() => this.emit('close', null)))
    return true
  }
}

describe('exclusive-move helper protocol & probe (unit)', () => {
  it('rejects invalid args, lockPath in paths, and old-binary exit 2', async () => {
    const root = await makeTempDir('orca-exmove-args-')
    const [lock, a, b] = at(root, 'tx.lock', 'a', 'b')
    for (const [lockPath, paths, spawn] of [
      ['relative.lock', [a, b], undefined],
      [lock, [a], undefined],
      [lock, [lock, b], undefined],
      [lock, [a, b], () => spawnNode('process.exit(2)')]
    ] as const) {
      await expect(open({ lockPath, paths, program: node, spawn })).rejects.toMatchObject({
        kind: 'protocol'
      })
    }
  })

  it('kills stalled child on timeout without startup race and leaves no orphan', async () => {
    const root = await makeTempDir('orca-exmove-timeout-')
    const [lockPath, a, b] = at(root, 'tx.lock', 'a', 'b')
    const booted = spawnNode("process.stdout.write('boot\\n'); setInterval(() => {}, 60000);")
    await new Promise<void>(
      (res, rej) => (booted.once('error', rej), booted.stdout.once('data', () => res()))
    )
    const spawn = () => (
      queueMicrotask(() => booted.stdout.emit('data', Buffer.from('ready exclusive-move-v1\n'))),
      booted
    )
    const stalled = await open({
      lockPath,
      paths: [a, b],
      commandTimeoutMs: 150,
      program: node,
      spawn
    })
    await expect(stalled.move(a, b)).rejects.toMatchObject({ kind: 'timeout' })
    expect([stalled.held(), isPidAlive(booted.pid ?? 0)]).toEqual([false, false])
  })

  it('rejects unsolicited partial tail, >256-char complete line, pipe errors, and stdout EOF', async () => {
    const root = await makeTempDir('orca-exmove-proto-')
    const [lockPath, a, b] = at(root, 'tx.lock', 'a', 'b')
    const base = { lockPath, paths: [a, b], program: process.execPath }
    const sayReady = "process.stdout.write('ready exclusive-move-v1\\n');"
    const hold = 'setInterval(()=>{},60000);'
    const openWith = (code: string) => open({ ...base, spawn: () => spawnNode(code) })
    // 1. Unsolicited partial tail right after ready in one chunk.
    await expect(
      openWith(`process.stdout.write('ready exclusive-move-v1\\no');${hold}`)
    ).rejects.toMatchObject({ kind: 'protocol' })

    // 2. Single chunk containing complete >256-char error line.
    const s2 = await openWith(
      `${sayReady}process.stdin.once('data',()=>process.stdout.write('err other '+'X'.repeat(1000)+'\\n'));${hold}`
    )
    await expect(s2.move(a, b)).rejects.toMatchObject({ kind: 'protocol' })
    expect(s2.held()).toBe(false)

    // 3. Idle stdout pipe error marks session closed and awaits child exit.
    let c3: ReturnType<typeof spawnNode> | undefined
    const s3 = await open({ ...base, spawn: () => (c3 = spawnNode(`${sayReady}${hold}`)) })
    expect(s3.held()).toBe(true)
    c3!.stdout.emit('error', new Error('broken stdout'))
    expect(s3.held()).toBe(false)
    await expect(s3.move(a, b)).rejects.toMatchObject({ kind: 'protocol' })
    await s3.close()
    expect(isPidAlive(c3!.pid ?? 0)).toBe(false)

    // 4. Premature stdout EOF invalidates session immediately, kills child, and never writes stdin.
    const f4 = new FakeChild()
    const s4 = await open({ ...base, spawn: () => f4 })
    expect(s4.held()).toBe(true)
    const eof = new Promise<void>((r) => f4.stdout.once('end', r))
    f4.stdout.end()
    await eof
    expect(s4.held()).toBe(false)
    await expect(s4.move(a, b)).rejects.toMatchObject({ kind: 'protocol' })
    await s4.close()
    expect([f4.killedByTest, f4.writes]).toEqual([true, []])

    // 5. Abort during spawn cancels startup; stuck-pipe timeout detaches abort and bounds close.
    const [ac, live] = [new AbortController(), new AbortController()]
    const [f5, f6, f7] = [new FakeChild(), new FakeChild(false, false), new FakeChild(false)]
    const timed = { ...base, commandTimeoutMs: 30, signal: live.signal }
    const aborted = open({ ...base, signal: ac.signal, spawn: () => (ac.abort(), f5) })
    await expect(aborted).rejects.toMatchObject({ kind: 'aborted' })
    await expect(open({ ...timed, spawn: () => f6 })).rejects.toMatchObject({ kind: 'timeout' })
    expect(getEventListeners(live.signal, 'abort').length).toBe(0)
    const s7 = await open({ ...timed, spawn: () => f7 })
    await expect(s7.move(a, b)).rejects.toMatchObject({ kind: 'timeout' })
    expect(getEventListeners(live.signal, 'abort').length).toBe(0)
    await s7.close()
    expect([f5.killedByTest, f6.killedByTest, f7.killedByTest]).toEqual([true, true, true])
    ;[f6, f7].forEach((f) => f.emit('close', null))

    // 6. Graceful close escalating to kill without close settles bounded with zero leaked timers/listeners.
    const [f8, f9] = [new FakeChild(false), new FakeChild(false)]
    const [s8, s9] = await Promise.all([
      open({ ...base, signal: live.signal, spawn: () => f8 }),
      open({ ...base, spawn: () => f9 })
    ])
    vi.useFakeTimers()
    try {
      let done8 = false
      const m8 = s8.move(a, b).catch((e: unknown) => e)
      const [p8, p9] = [s8.close().then(() => (done8 = true)), s9.close()]
      await vi.advanceTimersByTimeAsync(999)
      expect([f8.killedByTest, done8]).toEqual([false, false])
      await vi.advanceTimersByTimeAsync(1)
      expect([f8.killedByTest, done8]).toEqual([true, false])
      f9.emit('close', null)
      await p9
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(250)
      expect([done8, vi.getTimerCount(), getEventListeners(live.signal, 'abort').length]).toEqual([
        true,
        0,
        0
      ])
      await p8
      expect(await m8).toMatchObject({ kind: 'failed', message: 'helper closed' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves pre-existing EEXIST dir/file sentinels and reports cleanup failure', async () => {
    const root = await makeTempDir('orca-exmove-probe-unit-')
    const realMkdir = fsPromises.mkdir.bind(fsPromises)
    let targetDir = ''
    vi.spyOn(fsPromises, 'mkdir').mockImplementationOnce(async (p, opts) => {
      targetDir = String(p)
      mkdirSync(targetDir, { mode: 0o700 })
      writeFileSync(join(targetDir, 'sentinel.txt'), 'keep-me')
      return realMkdir(p, opts)
    })
    const r0 = await probe({ probeParentDir: root })
    expect(r0).toMatchObject({ supported: false, code: 'EEXIST' })
    expect(await readFile(join(targetDir, 'sentinel.txt'), 'utf8')).toBe('keep-me')

    // Foreign src-a or probe.lock planted after mkdir must survive EEXIST untouched.
    for (const foreign of ['src-a', 'probe.lock']) {
      let planted = ''
      vi.spyOn(fsPromises, 'mkdir').mockImplementationOnce(async (p, opts) => {
        const res = await realMkdir(p, opts)
        writeFileSync(join((planted = String(p)), foreign), 'foreign-keep')
        return res
      })
      const r1 = await probe({ probeParentDir: root })
      expect(r1).toMatchObject({
        supported: false,
        code: 'EEXIST',
        reason: expect.stringContaining('cleanup (ENOTEMPTY)')
      })
      expect(await readFile(join(planted, foreign), 'utf8')).toBe('foreign-keep')
    }

    // Cleanup failure (e.g., ENOTEMPTY on rmdir) must not be swallowed.
    vi.spyOn(fsPromises, 'rmdir').mockRejectedValueOnce(
      Object.assign(new Error('not empty'), { code: 'ENOTEMPTY' })
    )
    const eio =
      "process.stdout.write('ready exclusive-move-v1\\n');process.stdin.on('data',()=>process.stdout.write('err other EIO\\n'));"
    const r2 = await probe({ probeParentDir: root, program: node, spawn: () => spawnNode(eio) })
    expect(r2).toMatchObject({ supported: false, reason: expect.stringContaining('cleanup') })
  })
})

describe.skipIf(process.env.ORCA_JOURNAL_NATIVE_LOCK_TEST !== '1')(
  'exclusive-move native helper (real binary)',
  () => {
    it('preserves both files on collision and consumes source with same identity on absent target', async () => {
      const root = await makeTempDir('.orca-exmove-collision-', true)
      const [lock, src, occ, abs] = at(root, 'tx.lock', 'stage.json', 'target.json', 'moved.json')
      const [srcB, occB] = [Buffer.from('{"stage":true}\n'), Buffer.from('{"existing":true}\n')]
      await Promise.all([writeFile(src, srcB), writeFile(occ, occB)])
      const bstat = (p: string) => lstat(p, { bigint: true })
      const [s0, o0] = await Promise.all([bstat(src), bstat(occ)])
      const s = await open({ lockPath: lock, paths: [src, occ, abs] })
      try {
        expect(s.held()).toBe(true)
        expect(await s.move(src, occ)).toEqual({ ok: false, kind: 'occupied', code: 'EEXIST' })
        const [s1, o1] = await Promise.all([bstat(src), bstat(occ)])
        expect([s1.dev, s1.ino, o1.dev, o1.ino]).toEqual([s0.dev, s0.ino, o0.dev, o0.ino])
        expect([await readFile(src), await readFile(occ)]).toEqual([srcB, occB])
        expect(await s.move(src, abs)).toEqual({ ok: true })
        await expect(lstat(src)).rejects.toThrow()
        const m = await bstat(abs)
        expect([m.dev, m.ino, await readFile(abs)]).toEqual([s0.dev, s0.ino, srcB])
      } finally {
        await s.close()
      }
      expect([s.held(), (await lstat(lock)).isFile()]).toEqual([false, true])
    })

    it('defers on busy lock, acquires after release, and kills on abort with no orphan', async () => {
      const root = await makeTempDir('.orca-exmove-busy-', true)
      const [lockPath, a, b] = at(root, 'tx.lock', 'a', 'b')
      const first = await open({ lockPath, paths: [a, b] })
      try {
        await expect(open({ lockPath, paths: [a, b] })).rejects.toMatchObject({ kind: 'busy' })
      } finally {
        await first.close()
      }
      let realPid = 0
      const ac = new AbortController()
      const second = await open({
        lockPath,
        paths: [a, b],
        signal: ac.signal,
        spawn: (spec) => {
          const c = spawnProcess(spec)
          return ((realPid = c.pid ?? 0), c)
        }
      })
      expect(second.held()).toBe(true)
      ac.abort()
      await second.close()
      expect([second.held(), isPidAlive(realPid)]).toEqual([false, false])
    })

    it('rejects moving live lock (direct, aliased, parent dir, symlink ancestor) and keeps lock exclusive', async () => {
      const root = await makeTempDir('.orca-exmove-selflock-', true)
      const bin = await nativeFileLockBinaryPath()
      const [lock, moved, a, b] = at(root, 'lock', 'moved', 'a', 'b')
      const args = ['--exclusive-move-v1', lock, lock, moved]
      const raw = spawnProcess({ program: bin, args, stdio: 'pipe' })
      const exited = new Promise<void>((res) => raw.once('close', () => res()))
      cleanups.push(async () => (raw.stdin.end(), await exited))
      let out = ''
      const nextLine = () =>
        new Promise<string>((resolve) => {
          const onData = (c: Buffer) => {
            const i = (out += c.toString('utf8')).indexOf('\n')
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
      const busyOpen = (lockPath: string) =>
        expect(open({ lockPath, paths: [a, b] })).rejects.toMatchObject({ kind: 'busy' })
      await busyOpen(lock)
      raw.stdin.end()
      await exited

      // Reject moving lock parent directory, symlink ancestor, and symlinked parent alias on POSIX.
      const einval = { ok: false, kind: 'other', code: 'EINVAL' }
      const [lockDir, movedDir, symAnc, aliasDir] = at(root, 'ld', 'md', 'sa', 'ad')
      await mkdir(lockDir)
      const lockInDir = join(lockDir, 'tx.lock')
      if (isPosix) {
        await Promise.all([symlink(lockDir, symAnc), symlink(root, aliasDir)])
      }
      const s = await open({
        lockPath: isPosix ? join(symAnc, 'tx.lock') : lockInDir,
        paths: isPosix ? [lockDir, symAnc, movedDir] : [lockDir, movedDir]
      })
      try {
        expect(await s.move(lockDir, movedDir)).toEqual(einval)
        if (isPosix) {
          expect(await s.move(symAnc, movedDir)).toEqual(einval)
        }
        await expect(lstat(movedDir)).rejects.toThrow()
        await busyOpen(lockInDir)
      } finally {
        await s.close()
      }
      if (isPosix) {
        const sAlias = await open({ lockPath: lock, paths: [join(aliasDir, 'lock'), moved] })
        try {
          expect(await sAlias.move(join(aliasDir, 'lock'), moved)).toEqual(einval)
          await busyOpen(lock)
        } finally {
          await sAlias.close()
        }
      }
    })

    it('rejects cross-volume/tmpfs operands even with a local-disk lock, symlink locks, and probes capability', async () => {
      const root = await makeTempDir('.orca-exmove-probe-', true)
      const [a, b] = at(root, 'a', 'b')
      if (isPosix) {
        const [target, link] = at(root, 'real.lock', 'sym.lock')
        await writeFile(target, '')
        await symlink(target, link)
        await expect(open({ lockPath: link, paths: [a, b] })).rejects.toBeInstanceOf(
          ExclusiveMoveSessionError
        )
      }
      if (process.platform === 'linux') {
        const shmStat = await statfs('/dev/shm').catch(() => null)
        if (shmStat?.type === 0x01021994) {
          const shmDir = await mkdtemp(join('/dev/shm', 'orca-exmove-shm-'))
          cleanups.push(() => rm(shmDir, { recursive: true, force: true }))
          const [shmA, shmB] = at(shmDir, 'a', 'b')
          await writeFile(shmA, 'tmpfs-bytes')
          const s = await open({ lockPath: join(root, 'disk.lock'), paths: [shmA, shmB] })
          try {
            const r = await s.move(shmA, shmB)
            expect(r).toEqual({ ok: false, kind: 'unsupported', code: 'EXDEV' })
            expect(await readFile(shmA, 'utf8')).toBe('tmpfs-bytes')
            await expect(lstat(shmB)).rejects.toThrow()
          } finally {
            await s.close()
          }
        }
      }
      const ok = await probe({ probeParentDir: root, sameVolumeDir: root })
      expect(ok).toEqual({ supported: true })
      const missing = await probe({ probeParentDir: root, program: join(root, 'missing') })
      expect(missing.supported).toBe(false)
      if (isPosix) {
        const linkDir = join(root, 'sym-dir')
        await symlink(root, linkDir)
        expect((await probe({ probeParentDir: linkDir })).supported).toBe(false)
      }
      if (process.platform === 'linux') {
        const [rSt, tSt] = await Promise.all(
          [root, tmpdir()].map((p) => lstat(p, { bigint: true }))
        )
        if (rSt.dev !== tSt.dev) {
          const exdev = await probe({ probeParentDir: root, sameVolumeDir: tmpdir() })
          expect(exdev).toMatchObject({ supported: false, code: 'EXDEV' })
        }
        if ((await statfs(tmpdir())).type === 0x01021994) {
          const tmp = await probe({ probeParentDir: tmpdir() })
          expect(tmp).toMatchObject({ supported: false, code: 'unsupported' })
        }
      }
    })
  }
)
