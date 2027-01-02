import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmod, lstat, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ps from '#shared/process-observation/darwin/libproc-process-table'
import {
  proveProviderProcessIdentity,
  sweepOrphanedProviderGroup
} from './provider-group-orphan-guard'
import {
  recoverProviderOwnership,
  sweepOrphanedProviderOwnership
} from './provider-ownership-journal'
import {
  providerOwnerPidAbsent,
  readPosixProcessRow,
  type ProviderProcessRow
} from './provider-process-row-read'

const MATCHING_ROW = '4242 1 4242 Thu Sep  3 16:02:01 2026\n'
const IDENTITY_ROW: ProviderProcessRow = {
  pid: 4242,
  ppid: 1,
  pgid: 4242,
  startedAt: '2026-09-03T16:02:01.000Z',
  startResolution: 'second'
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('readPosixProcessRow', () => {
  it('refuses to kill from a timed-out, signalled, truncated, or non-zero ps read while keeping clean reads', async () => {
    const runPs = vi.spyOn(ps, 'runPsInProcess')
    const readProcessRow = (pid: number, resolution?: ProviderProcessRow['startResolution']) =>
      readPosixProcessRow(pid, resolution, 'darwin')
    const identity = { pgid: 4242, leader: IDENTITY_ROW, watcher: IDENTITY_ROW }

    runPs.mockResolvedValue({
      code: null,
      signal: 'SIGTERM',
      stdout: MATCHING_ROW,
      stderr: '',
      timedOut: true,
      outputTruncated: false
    })
    const timedOutSignals: (NodeJS.Signals | 0)[] = []
    expect(
      await sweepOrphanedProviderGroup(identity, {
        readProcessRow,
        signalGroup: (_pgid, signal) => {
          timedOutSignals.push(signal)
        }
      })
    ).toBe('refused')
    expect(timedOutSignals).toEqual([0])

    runPs.mockResolvedValueOnce({
      code: null,
      signal: 'SIGTERM',
      stdout: MATCHING_ROW,
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
    expect(await readProcessRow(4242, 'second')).toBe('unverifiable')

    runPs.mockResolvedValueOnce({
      code: 0,
      signal: null,
      stdout: MATCHING_ROW,
      stderr: '',
      timedOut: false,
      outputTruncated: true
    })
    expect(await readProcessRow(4242, 'second')).toBe('unverifiable')

    runPs.mockResolvedValueOnce({
      code: 1,
      signal: null,
      stdout: MATCHING_ROW,
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
    expect(await readProcessRow(4242, 'second')).toBe('unverifiable')

    runPs.mockResolvedValueOnce({
      code: 1,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      outputTruncated: true
    })
    expect(await readProcessRow(4242, 'second')).toBe('unverifiable')

    runPs.mockResolvedValueOnce({
      code: 1,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
    expect(await readProcessRow(4242, 'second')).toBeNull()

    runPs.mockResolvedValueOnce({
      code: 0,
      signal: null,
      stdout: MATCHING_ROW,
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
    const cleanSignals: (NodeJS.Signals | 0)[] = []
    expect(
      await sweepOrphanedProviderGroup(identity, {
        readProcessRow,
        signalGroup: (_pgid, signal) => {
          cleanSignals.push(signal)
        }
      })
    ).toBe('killed')
    expect(cleanSignals).toEqual([0, 'SIGKILL'])
  })
})

const TEST_BOOT_ID = '11111111-1111-4111-8111-111111111111'
const FOREIGN_BOOT_ID = '22222222-2222-4222-8222-222222222222'

function mismatchedStartedAt(row: ProviderProcessRow): string {
  if (row.startResolution === 'clock-tick') {
    return row.startedAt === 'clock-tick:1' ? 'clock-tick:2' : 'clock-tick:1'
  }
  if (row.startResolution === 'microsecond') {
    return row.startedAt === 'microsecond:1:0' ? 'microsecond:2:0' : 'microsecond:1:0'
  }
  return '1970-01-01T00:00:00.000Z'
}

async function spawnSleeper(detached: boolean): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], {
    detached,
    stdio: 'ignore'
  })
  await once(child, 'spawn')
  return child
}

async function writeOwnershipRecord(
  dir: string,
  options: {
    bootId?: string
    host?: string
    owner: ProviderProcessRow
    leader: ProviderProcessRow
  }
): Promise<string> {
  const nonce = randomUUID()
  const path = join(dir, `${nonce}.json`)
  const record = {
    version: 1,
    nonce,
    hostname: options.host ?? hostname(),
    statePath: resolve(dir),
    bootId: options.bootId ?? TEST_BOOT_ID,
    owner: options.owner,
    leader: options.leader,
    watcher: options.leader,
    pgid: options.leader.pid
  }
  await writeFile(path, JSON.stringify(record), { mode: 0o600 })
  return path
}

function killQuietly(pid: number | undefined, group: boolean): void {
  if (!pid) {
    return
  }
  try {
    process.kill(group ? -pid : pid, 'SIGKILL')
  } catch {
    // Already exited during the test.
  }
}

describe.skipIf(process.platform === 'win32')('sweepOrphanedProviderOwnership', () => {
  it('re-scans after owner exit, sweeps reused process.pid owners, and protects mismatched leaders', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-ownership-sweep-'))
    const children: { child: ChildProcess; group: boolean }[] = []
    try {
      await chmod(dir, 0o700)
      const ownerChild = await spawnSleeper(false)
      const targetChild = await spawnSleeper(true)
      const protectedChild = await spawnSleeper(true)
      children.push(
        { child: ownerChild, group: false },
        { child: targetChild, group: true },
        { child: protectedChild, group: true }
      )
      const [ownerRow, targetRow, protectedRow, selfRow] = await Promise.all([
        proveProviderProcessIdentity(ownerChild.pid!),
        proveProviderProcessIdentity(targetChild.pid!),
        proveProviderProcessIdentity(protectedChild.pid!),
        proveProviderProcessIdentity(process.pid)
      ])
      expect(ownerRow && targetRow && protectedRow && selfRow).toBeTruthy()
      if (!ownerRow || !targetRow || !protectedRow || !selfRow) {
        return
      }

      const liveRecord = await writeOwnershipRecord(dir, { owner: ownerRow, leader: targetRow })
      const deadOwner = { ...ownerRow, startedAt: mismatchedStartedAt(ownerRow) }
      await writeOwnershipRecord(dir, {
        owner: deadOwner,
        leader: { ...protectedRow, startedAt: mismatchedStartedAt(protectedRow) }
      })
      const foreignRecord = await writeOwnershipRecord(dir, {
        bootId: FOREIGN_BOOT_ID,
        host: 'other-host.invalid',
        owner: deadOwner,
        leader: protectedRow
      })

      expect(await sweepOrphanedProviderOwnership(dir, TEST_BOOT_ID)).toBe(false)
      expect(providerOwnerPidAbsent(targetChild.pid!)).toBe(false)
      expect(providerOwnerPidAbsent(protectedChild.pid!)).toBe(false)
      await expect(lstat(liveRecord)).resolves.toBeDefined()

      ownerChild.kill('SIGKILL')
      await once(ownerChild, 'exit')
      expect(await sweepOrphanedProviderOwnership(dir, TEST_BOOT_ID)).toBe(true)
      expect(providerOwnerPidAbsent(targetChild.pid!)).toBe(true)
      expect(providerOwnerPidAbsent(protectedChild.pid!)).toBe(false)
      await expect(lstat(liveRecord)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(lstat(foreignRecord)).resolves.toBeDefined()

      // Owner PID reuse matching process.pid must still be swept via startedAt mismatch.
      const reusedTarget = await spawnSleeper(true)
      children.push({ child: reusedTarget, group: true })
      const reusedTargetRow = await proveProviderProcessIdentity(reusedTarget.pid!)
      expect(reusedTargetRow).toBeTruthy()
      if (!reusedTargetRow) {
        return
      }
      const reusedOwnerRecord = await writeOwnershipRecord(dir, {
        owner: { ...selfRow, startedAt: mismatchedStartedAt(selfRow) },
        leader: reusedTargetRow
      })
      expect(await sweepOrphanedProviderOwnership(dir, TEST_BOOT_ID)).toBe(true)
      expect(providerOwnerPidAbsent(reusedTarget.pid!)).toBe(true)
      await expect(lstat(reusedOwnerRecord)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      for (const { child, group } of children) {
        killQuietly(child.pid, group)
      }
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('handles missing dirs, createIfMissing racing, invalid bootId, and privacy errors', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-ownership-coalesce-'))
    try {
      const missingDir = join(root, 'missing-journal')
      expect(await sweepOrphanedProviderOwnership(missingDir, TEST_BOOT_ID)).toBe(false)
      await expect(lstat(missingDir)).rejects.toMatchObject({ code: 'ENOENT' })

      const racingDir = join(root, 'racing-journal')
      const [swept] = await Promise.all([
        sweepOrphanedProviderOwnership(racingDir, TEST_BOOT_ID),
        recoverProviderOwnership(racingDir, TEST_BOOT_ID)
      ])
      expect(swept).toBe(false)
      const info = await lstat(racingDir)
      expect(info.isDirectory()).toBe(true)
      expect(info.mode & 0o077).toBe(0)

      const selfRow = await proveProviderProcessIdentity(process.pid)
      expect(selfRow).toBeTruthy()
      if (!selfRow) {
        return
      }
      const keptRecord = await writeOwnershipRecord(racingDir, {
        owner: selfRow,
        leader: selfRow
      })
      expect(await sweepOrphanedProviderOwnership(racingDir, 'not-a-uuid')).toBe(false)
      await expect(lstat(keptRecord)).resolves.toBeDefined()

      const notADir = join(root, 'public-journal')
      await writeFile(notADir, 'not-a-dir')
      const results = await Promise.allSettled([
        sweepOrphanedProviderOwnership(notADir, TEST_BOOT_ID),
        recoverProviderOwnership(notADir, TEST_BOOT_ID)
      ])
      expect(results[0].status).toBe('rejected')
      expect(results[1].status).toBe('rejected')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
