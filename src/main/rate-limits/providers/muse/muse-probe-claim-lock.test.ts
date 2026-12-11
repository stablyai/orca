import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireMuseProbeClaimLock, withMuseProbeAccountGuard } from './muse-probe-claim-lock'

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

  it('serializes simultaneous stale-guard recovery without removing a replacement guard', async () => {
    const dir = makeTempDir('muse-probe-guard-recovery-')
    const guard = path.join(dir, 'account-race.lock.guard')
    mkdirSync(guard)
    const owner = path.join(guard, `${getExitedPid()}-00000000-0000-4000-8000-000000000000`)
    writeFileSync(owner, '')
    const aged = new Date(Date.now() - 20_000)
    utimesSync(owner, aged, aged)
    let active = 0
    let peak = 0
    const run = () =>
      withMuseProbeAccountGuard(dir, 'race', async () => {
        active += 1
        peak = Math.max(peak, active)
        await new Promise((resolve) => setTimeout(resolve, 25))
        active -= 1
      })
    const outcomes = await Promise.all([run(), run()])
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true])
    expect(peak).toBe(1)
  })
})
