import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
      await session.prepare([home1, home2])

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

      // On 'unavailable', home2 skips spawning too; on 'unknown', each home probes once (not 50x).
      expect(sweepLockFolder).toHaveBeenCalledTimes(outcome === 'unavailable' ? 1 : 2)
      expect(openCount).toBe(1)
      expect(closedCount).toBe(49)
    }
  })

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
        await session.prepare([home])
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
})
