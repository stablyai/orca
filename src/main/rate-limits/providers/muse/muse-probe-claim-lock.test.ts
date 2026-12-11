import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acquireMuseProbeClaimLock, withMuseProbeAccountGuard } from './muse-probe-claim-lock'
import {
  currentProcessIdentity,
  currentProcessStartTime,
  isProcessInstanceAlive
} from './muse-probe-account-guard'

const NOW = 1_800_000_000_000

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function getExitedPid(): number {
  const result = spawnSync(process.execPath, ['-e', 'process.exit(0)'])
  if (typeof result.pid !== 'number' || result.pid <= 0) {
    throw new Error('Could not obtain an exited child PID for crash-recovery test')
  }
  return result.pid
}

describe('Muse cross-process probe claim lock', () => {
  it('uses boot-relative Linux identities and conservatively preserves legacy live owners', async () => {
    const identity = '01234567-89ab-cdef-0123-456789abcdef:12345'
    const matching = async () => identity
    expect(await isProcessInstanceAlive(process.pid, 1, null, 'linux', matching)).toBe(true)
    expect(await isProcessInstanceAlive(process.pid, 1, 'bad', 'linux', matching)).toBe(true)
    expect(await isProcessInstanceAlive(process.pid, 1, identity, 'linux', matching)).toBe(true)
    expect(
      await isProcessInstanceAlive(process.pid, 1, identity, 'linux', async () =>
        identity.replace('12345', '12346')
      )
    ).toBe(false)
    expect(await isProcessInstanceAlive(process.pid, 1, identity, 'linux', async () => null)).toBe(
      true
    )
    if (process.platform === 'linux') {
      expect(await currentProcessIdentity()).toMatch(/^[\da-f-]{36}:\d+$/i)
    }
  })

  it('reports a failed guard release and retries only its own guard', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) {
      return
    }
    const dir = makeTempDir('muse-probe-guard-release-')
    vi.useFakeTimers()
    try {
      const result = await withMuseProbeAccountGuard(dir, 'retry-release', async () => {
        chmodSync(dir, 0o500)
        return 'completed'
      })
      expect(result.ok).toBe(false)
      if (result.ok || result.reason !== 'release-failed') {
        throw new Error('Expected a guard release failure')
      }
      expect(result.value).toBe('completed')
      expect(existsSync(path.join(dir, 'account-retry-release.lock.guard'))).toBe(true)
      chmodSync(dir, 0o700)
      await vi.advanceTimersByTimeAsync(1_000)
      await result.cleanup
      expect(existsSync(path.join(dir, 'account-retry-release.lock.guard'))).toBe(false)
      expect((await withMuseProbeAccountGuard(dir, 'retry-release', async () => true)).ok).toBe(
        true
      )
      const replaced = await withMuseProbeAccountGuard(dir, 'replacement', async () => {
        chmodSync(dir, 0o500)
        return true
      })
      expect(replaced.ok).toBe(false)
      if (replaced.ok || replaced.reason !== 'release-failed') {
        throw new Error('Expected a guard release failure')
      }
      chmodSync(dir, 0o700)
      const guard = path.join(dir, 'account-replacement.lock.guard')
      renameSync(guard, `${guard}.old`)
      mkdirSync(guard)
      const newOwner = path.join(guard, 'replacement-owner')
      writeFileSync(newOwner, '')
      await vi.advanceTimersByTimeAsync(1_000)
      await replaced.cleanup
      expect(existsSync(newOwner)).toBe(true)
    } finally {
      chmodSync(dir, 0o700)
      vi.useRealTimers()
    }
  })

  it('grants at most one concurrent claim, protects live owners, and serializes dead-owner recovery', async () => {
    const lockDir = makeTempDir('muse-probe-atomic-lock-')

    // Two concurrent contenders racing on an unlocked account only grant one claim.
    const [claimA, claimB] = await Promise.all([
      acquireMuseProbeClaimLock(lockDir, 'acct-race', NOW, 30_000),
      acquireMuseProbeClaimLock(lockDir, 'acct-race', NOW, 30_000)
    ])
    const winners = [claimA, claimB].filter((c) => c.acquired)
    expect(winners).toHaveLength(1)
    if (winners[0]?.acquired) {
      expect(await winners[0].isOwned()).toBe(true)
      expect(await winners[0].renew(NOW + 5_000, 30_000)).toBe(true)
      expect(await acquireMuseProbeClaimLock(lockDir, 'acct-race', NOW + 31_000, 30_000)).toEqual({
        acquired: false,
        retryAtMs: NOW + 35_000
      })
      await winners[0].release()
    }

    // Live-owner protection: an expired claim whose owner process is still alive must NOT be stolen.
    const liveClaim = await acquireMuseProbeClaimLock(lockDir, 'acct-live', NOW - 60_000, 10_000)
    expect(liveClaim.acquired).toBe(true)
    const deniedWhileLive = await acquireMuseProbeClaimLock(lockDir, 'acct-live', NOW, 30_000)
    expect(deniedWhileLive.acquired).toBe(false)
    if (liveClaim.acquired) {
      await liveClaim.release()
    }

    // Crash recovery: expired claim from an exited process is reclaimed by exactly one contender.
    const deadPid = getExitedPid()
    const abandonedLockPath = path.join(lockDir, 'account-acct-abandoned.lock')
    writeFileSync(
      abandonedLockPath,
      JSON.stringify({
        token: 'dead-owner-token',
        pid: deadPid,
        createdAtMs: NOW - 60_000,
        expiresAtMs: NOW - 10_000
      }),
      'utf8'
    )
    const [reclaimA, reclaimB] = await Promise.all([
      acquireMuseProbeClaimLock(lockDir, 'acct-abandoned', NOW, 30_000),
      acquireMuseProbeClaimLock(lockDir, 'acct-abandoned', NOW, 30_000)
    ])
    const reclaimWinners = [reclaimA, reclaimB].filter((c) => c.acquired)
    expect(reclaimWinners).toHaveLength(1)
    const winner = reclaimWinners[0]
    if (winner?.acquired) {
      expect(await winner.isOwned()).toBe(true)
      expect(JSON.parse(readFileSync(abandonedLockPath, 'utf8')).token).toBe(winner.token)
      await winner.release()
    }
  })

  it('binds release and renewal to the acquired claim token and never deletes unreadable locks', async () => {
    const lockDir = makeTempDir('muse-probe-owned-lock-')

    // Ownership-bound release: an old holder's release() must never unlink a replacement owner's lock.
    const oldHolder = await acquireMuseProbeClaimLock(lockDir, 'acct-owned-release', NOW, 30_000)
    expect(oldHolder.acquired).toBe(true)
    const ownedReleasePath = path.join(lockDir, 'account-acct-owned-release.lock')
    writeFileSync(
      ownedReleasePath,
      JSON.stringify({
        token: 'replacement-token',
        pid: process.pid,
        createdAtMs: NOW,
        expiresAtMs: NOW + 60_000
      }),
      'utf8'
    )
    if (oldHolder.acquired) {
      expect(await oldHolder.isOwned()).toBe(false)
      expect(await oldHolder.renew(NOW + 1_000, 30_000)).toBe(false)
      await oldHolder.release()
    }
    expect(existsSync(ownedReleasePath)).toBe(true)
    expect(JSON.parse(readFileSync(ownedReleasePath, 'utf8')).token).toBe('replacement-token')

    // Inconclusive read (EACCES): decline claim without deleting the unreadable lock file.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const deadPid = getExitedPid()
      const unreadablePath = path.join(lockDir, 'account-acct-unreadable.lock')
      writeFileSync(
        unreadablePath,
        JSON.stringify({
          token: 'unreadable-token',
          pid: deadPid,
          createdAtMs: NOW - 60_000,
          expiresAtMs: NOW - 10_000
        }),
        'utf8'
      )
      const aged = new Date(Date.now() - 10_000)
      utimesSync(unreadablePath, aged, aged)
      chmodSync(unreadablePath, 0o000)
      try {
        const unreadableClaim = await acquireMuseProbeClaimLock(
          lockDir,
          'acct-unreadable',
          NOW,
          30_000
        )
        expect(unreadableClaim.acquired).toBe(false)
        expect(existsSync(unreadablePath)).toBe(true)
      } finally {
        chmodSync(unreadablePath, 0o600)
      }
    }
  })

  it('keeps a failed release retryable until its guard becomes available', async () => {
    const dir = makeTempDir('muse-probe-release-retry-')
    const claim = await acquireMuseProbeClaimLock(dir, 'retry', NOW, 30_000)
    expect(claim.acquired).toBe(true)
    if (!claim.acquired) {
      return
    }
    const guard = path.join(dir, 'account-retry.lock.guard')
    mkdirSync(guard)
    const owner = path.join(guard, `${process.pid}-00000000-0000-4000-8000-000000000000`)
    writeFileSync(owner, '')
    expect(await claim.release()).toBe(false)
    expect(await claim.isOwned()).toBe(true)
    unlinkSync(owner)
    rmdirSync(guard)
    expect(await claim.release()).toBe(true)
    const next = await acquireMuseProbeClaimLock(dir, 'retry', NOW, 30_000)
    expect(next.acquired).toBe(true)
    if (next.acquired) {
      await next.release()
    }
  })

  it('recovers an old empty guard and a claim whose PID was reused', async () => {
    const dir = makeTempDir('muse-probe-crash-recovery-')
    const guard = path.join(dir, 'account-empty.lock.guard')
    mkdirSync(guard)
    const aged = new Date(Date.now() - 20_000)
    utimesSync(guard, aged, aged)
    expect((await withMuseProbeAccountGuard(dir, 'empty', async () => true)).ok).toBe(true)
    if ((await currentProcessStartTime()) === null) {
      return
    }
    const lock = path.join(dir, 'account-reused.lock')
    writeFileSync(
      lock,
      JSON.stringify({
        token: 'old',
        pid: process.pid,
        processStartTimeMs: 1,
        expiresAtMs: NOW - 1
      })
    )
    const claim = await acquireMuseProbeClaimLock(dir, 'reused', NOW, 30_000)
    expect(claim.acquired).toBe(true)
    if (claim.acquired) {
      await claim.release()
    }
    const staleGuard = path.join(dir, 'account-reused-guard.lock.guard')
    mkdirSync(staleGuard)
    const staleOwner = path.join(staleGuard, `${process.pid}-00000000-0000-4000-8000-000000000000`)
    writeFileSync(staleOwner, JSON.stringify({ startedAt: 1 }))
    utimesSync(staleOwner, aged, aged)
    expect((await withMuseProbeAccountGuard(dir, 'reused-guard', async () => true)).ok).toBe(true)
  })

  it('does not rerun a guarded operation that fails with a contention-shaped error', async () => {
    const dir = makeTempDir('muse-probe-guard-error-')
    let calls = 0
    const result = await withMuseProbeAccountGuard(dir, 'error', async () => {
      calls += 1
      throw Object.assign(new Error('write failed'), { code: 'EEXIST' })
    })
    expect(result.ok).toBe(false)
    expect(calls).toBe(1)
  })

  it('serializes simultaneous stale-guard recovery without removing a replacement guard', async () => {
    const dir = makeTempDir('muse-probe-guard-recovery-')
    const guard = path.join(dir, 'account-race.lock.guard')
    mkdirSync(guard)
    const owner = path.join(guard, `${getExitedPid()}-00000000-0000-4000-8000-000000000000`)
    writeFileSync(owner, '')
    const aged = new Date(Date.now() - 20_000)
    utimesSync(owner, aged, aged)
    let enter!: () => void
    let release!: () => void
    let contend!: () => void
    const entered = new Promise<void>((resolve) => {
      enter = resolve
    })
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const contended = new Promise<void>((resolve) => {
      contend = resolve
    })
    let active = 0
    let peak = 0
    const first = withMuseProbeAccountGuard(
      dir,
      'race',
      async () => {
        active += 1
        peak = Math.max(peak, active)
        enter()
        await held
        active -= 1
      },
      contend
    )
    const second = withMuseProbeAccountGuard(
      dir,
      'race',
      async () => {
        active += 1
        peak = Math.max(peak, active)
        active -= 1
      },
      contend
    )
    await entered
    await contended
    expect(existsSync(guard)).toBe(true)
    release()
    const outcomes = await Promise.all([first, second])
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true])
    expect(peak).toBe(1)
  })
})
