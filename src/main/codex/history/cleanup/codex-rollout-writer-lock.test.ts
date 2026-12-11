import { spawn, type ChildProcess } from 'node:child_process'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sweepCodexThreadLockFolder } from '../shared-store/codex-thread-writer-locks'
import { createCodexWriterLockSession, hasCodexWriterLock } from './codex-rollout-writer-lock'

const THREAD_ID = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51'
const STEM = `sessions/2026/11/18/rollout-2026-11-18T10-00-00-${THREAD_ID}.jsonl`
const tempDirs: string[] = []
const children: ChildProcess[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-codex-lock-'))
  tempDirs.push(dir)
  return dir
}

async function holdRealFlock(lockFilePath: string): Promise<() => Promise<void>> {
  const child = spawn(
    'perl',
    [
      '-e',
      'use Fcntl qw(:flock); $|=1; open(my $f, "+>>", $ARGV[0]) or die $!; flock($f, LOCK_EX | LOCK_NB) or die $!; print "locked\\n"; <STDIN>;',
      lockFilePath
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  )
  children.push(child)
  await new Promise<void>((resolve, reject) => {
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
      if (out.includes('locked')) {
        resolve()
      }
    })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (!out.includes('locked')) {
        reject(new Error(`lock holder exited (${code})`))
      }
    })
  })
  return async () => {
    child.stdin.end()
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) {
        resolve()
      } else {
        child.once('exit', () => resolve())
      }
    })
  }
}

describe('hasCodexWriterLock', () => {
  it('requires positive lock-file evidence', async () => {
    const home = makeTempHome()
    expect(await hasCodexWriterLock([home], STEM)).toBe(false)

    const locks = join(home, 'thread-writer-locks')
    mkdirSync(locks, { recursive: true })
    writeFileSync(join(locks, `${THREAD_ID}.lock`), '')
    expect(await hasCodexWriterLock([home], STEM)).toBe(true)
  })
})

describe('createCodexWriterLockSession', () => {
  it('probes once per sweep on unavailable or unknown helper and uses lstat for all 50 candidates', async () => {
    for (const outcome of ['unavailable', 'unknown'] as const) {
      const home1 = makeTempHome()
      const home2 = makeTempHome()
      mkdirSync(join(home1, 'thread-writer-locks'), { recursive: true })
      mkdirSync(join(home2, 'thread-writer-locks'), { recursive: true })
      const lockedId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a01'
      writeFileSync(join(home1, 'thread-writer-locks', `${lockedId}.lock`), '')

      const sweepLockFolder = vi.fn(async () => outcome)
      const session = createCodexWriterLockSession({ sweepLockFolder })
      await session.prepare([home1, home2], [lockedId])

      let openCount = 0
      let closedCount = 0
      for (let i = 1; i <= 50; i++) {
        const suffix = i.toString(16).padStart(2, '0')
        const stem = `sessions/2026/11/18/rollout-2026-11-18T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a${suffix}.jsonl`
        if (await session.isOpen([home1, home2], stem)) {
          openCount += 1
        } else {
          closedCount += 1
        }
      }

      expect(sweepLockFolder).toHaveBeenCalledTimes(outcome === 'unavailable' ? 1 : 2)
      expect(openCount).toBe(1)
      expect(closedCount).toBe(49)
    }
  })

  it('keeps everything fail-safe when no home has a thread-writer-locks directory', async () => {
    const home = makeTempHome()
    const sweepLockFolder = vi.fn(
      async (_locksDir: string, _sweepIds: readonly string[]) => 'swept' as const
    )
    const session = createCodexWriterLockSession({ sweepLockFolder })
    await session.prepare([home])
    expect(await session.isOpen([home], STEM)).toBe(true)
    expect(sweepLockFolder).not.toHaveBeenCalled()
  })

  it('still checks locks created mid-sweep in a home whose lock directory was initially absent', async () => {
    const homeWithLocks = makeTempHome()
    const homeInitiallyAbsent = makeTempHome()
    mkdirSync(join(homeWithLocks, 'thread-writer-locks'), { recursive: true })

    const sweepLockFolder = vi.fn(
      async (_locksDir: string, _sweepIds: readonly string[]) => 'swept' as const
    )
    const session = createCodexWriterLockSession({ sweepLockFolder })
    await session.prepare([homeWithLocks, homeInitiallyAbsent])
    expect(await session.isOpen([homeWithLocks, homeInitiallyAbsent], STEM)).toBe(false)

    // Codex creates thread-writer-locks and opens THREAD_ID mid-sweep in the second home.
    const lateLocks = join(homeInitiallyAbsent, 'thread-writer-locks')
    mkdirSync(lateLocks, { recursive: true })
    writeFileSync(join(lateLocks, `${THREAD_ID}.lock`), '')
    expect(await session.isOpen([homeWithLocks, homeInitiallyAbsent], STEM)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'deduplicates sweeps across ancestor and home symlinks pointing to one physical lock dir',
    async () => {
      const container = makeTempHome()
      const realHome = join(container, 'real-home')
      mkdirSync(join(realHome, 'thread-writer-locks'), { recursive: true })
      const aliases = [realHome]
      for (let i = 1; i <= 5; i++) {
        const alias = join(container, `alias-${i}`)
        symlinkSync(realHome, alias)
        aliases.push(alias)
      }

      const sweepLockFolder = vi.fn(
        async (_locksDir: string, _sweepIds: readonly string[]) => 'swept' as const
      )
      const session = createCodexWriterLockSession({ sweepLockFolder })
      await session.prepare(aliases, [THREAD_ID])
      expect(sweepLockFolder).toHaveBeenCalledTimes(1)
    }
  )

  it('sweeps >200 candidate IDs in one scoped call and skips already-swept IDs on later folders', async () => {
    const home = makeTempHome()
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const allIds = Array.from(
      { length: 250 },
      (_, i) => `0199a1b2-c3d4-7e5f-8a9b-${(i + 1).toString(16).padStart(12, '0')}`
    )
    const sweepLockFolder = vi.fn(
      async (_locksDir: string, _sweepIds: readonly string[]) => 'swept' as const
    )
    const session = createCodexWriterLockSession({ sweepLockFolder })

    await session.prepare([home], allIds)
    await session.prepare([home], allIds.slice(0, 50))
    expect(sweepLockFolder).toHaveBeenCalledTimes(1)
    expect(sweepLockFolder.mock.calls[0]?.[1]).toHaveLength(250)
  })

  it('stops admitting later home probes immediately when AbortSignal fires during preparation', async () => {
    const homes = Array.from({ length: 5 }, () => {
      const home = makeTempHome()
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
      return home
    })
    const controller = new AbortController()
    const sweepLockFolder = vi.fn(async () => {
      controller.abort()
      return 'swept' as const
    })
    const session = createCodexWriterLockSession({ sweepLockFolder })
    await expect(session.prepare(homes, [THREAD_ID], controller.signal)).rejects.toThrow()
    expect(sweepLockFolder).toHaveBeenCalledTimes(1)
  })

  it.skipIf(process.platform === 'win32')(
    'returns unavailable instead of running the shell per-lock fallback when perl is missing',
    async () => {
      const home = makeTempHome()
      const locks = join(home, 'thread-writer-locks')
      mkdirSync(locks, { recursive: true })
      writeFileSync(join(locks, `${THREAD_ID}.lock`), '')

      const result = await sweepCodexThreadLockFolder(locks, [THREAD_ID], {
        perlPath: join(home, 'nonexistent-perl-binary')
      })
      expect(result).toBe('unavailable')
      // Lock file was not touched via sh fallback.
      expect(await hasCodexWriterLock([home], STEM)).toBe(true)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'unlinks stale .lock files once while keeping actively flock-held locks',
    async () => {
      const home = makeTempHome()
      const locks = join(home, 'thread-writer-locks')
      mkdirSync(locks, { recursive: true })
      const staleId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a10'
      const heldId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a11'
      writeFileSync(join(locks, `${staleId}.lock`), '')
      const release = await holdRealFlock(join(locks, `${heldId}.lock`))
      try {
        const session = createCodexWriterLockSession()
        await session.prepare([home], [staleId, heldId])
        expect(
          await session.isOpen(
            [home],
            `sessions/2026/11/18/rollout-2026-11-18T10-00-00-${staleId}.jsonl`
          )
        ).toBe(false)
        expect(
          await session.isOpen(
            [home],
            `sessions/2026/11/18/rollout-2026-11-18T10-00-00-${heldId}.jsonl`
          )
        ).toBe(true)
      } finally {
        await release()
      }
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'keeps distinct NFC and NFD POSIX homes separate without merging cached lock state',
    async () => {
      const container = makeTempHome()
      const homeNfc = join(container, 'caf\u00e9')
      const homeNfd = join(container, 'cafe\u0301')
      mkdirSync(join(homeNfc, 'thread-writer-locks'), { recursive: true })
      mkdirSync(join(homeNfd, 'thread-writer-locks'), { recursive: true })
      expect(lstatSync(homeNfc).ino).not.toBe(lstatSync(homeNfd).ino)

      writeFileSync(join(homeNfd, 'thread-writer-locks', `${THREAD_ID}.lock`), '')
      const sweepLockFolder = vi.fn(
        async (_locksDir: string, _sweepIds: readonly string[]) => 'swept' as const
      )
      const session = createCodexWriterLockSession({ sweepLockFolder })
      await session.prepare([homeNfc, homeNfd], [THREAD_ID])

      expect(await session.isOpen([homeNfc, homeNfd], STEM)).toBe(true)
      expect(sweepLockFolder).toHaveBeenCalledTimes(2)
    }
  )

  it.skipIf(process.platform === 'win32')(
    're-resolves home symlinks per check and keeps rollouts when a symlink retargets mid-sweep',
    async () => {
      const container = makeTempHome()
      const homeA = join(container, 'home-a')
      const homeB = join(container, 'home-b')
      const homeLink = join(container, 'home-link')
      mkdirSync(join(homeA, 'thread-writer-locks'), { recursive: true })
      mkdirSync(join(homeB, 'thread-writer-locks'), { recursive: true })
      symlinkSync(homeA, homeLink)
      writeFileSync(join(homeB, 'thread-writer-locks', `${THREAD_ID}.lock`), '')

      const sweepLockFolder = vi.fn(
        async (_locksDir: string, _sweepIds: readonly string[]) => 'swept' as const
      )
      const session = createCodexWriterLockSession({ sweepLockFolder })
      await session.prepare([homeLink], [THREAD_ID])
      expect(await session.isOpen([homeLink], STEM)).toBe(false)

      unlinkSync(homeLink)
      symlinkSync(homeB, homeLink)
      expect(await session.isOpen([homeLink], STEM)).toBe(true)
    }
  )
})
