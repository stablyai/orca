import { access, mkdir, mkdtemp, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { nativeChatScratchFolderName } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import {
  CRASH_DUMP_RETENTION_MS,
  MAX_COOKIE_DIAG_LOG_BYTES,
  ROTATED_LOG_RETENTION_MS,
  SCRATCH_RETENTION_MS,
  sweepDisposableAppStorage
} from './app-storage-cleanup'

const NOW = Date.parse('2026-12-22T12:00:00.000Z')
let tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
  tempDirs = []
})

async function exists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath)
    return true
  } catch {
    return false
  }
}

async function touch(targetPath: string, mtimeMs: number): Promise<void> {
  const date = new Date(mtimeMs)
  await utimes(targetPath, date, date)
}

describe('sweepDisposableAppStorage', () => {
  it('removes aged orphaned non-git scratch, crash dumps, rotated logs, and oversized diag log while preserving protected files', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-app-storage-cleanup-'))
    tempDirs.push(userDataPath)

    const activeId = 'active-session-id'
    const activeScratch = join(userDataPath, 'chat-scratch', nativeChatScratchFolderName(activeId))
    const orphanScratch = join(
      userDataPath,
      'chat-scratch',
      nativeChatScratchFolderName('orphan-session')
    )
    const gitScratch = join(
      userDataPath,
      'chat-scratch',
      nativeChatScratchFolderName('git-session')
    )
    const freshScratch = join(
      userDataPath,
      'chat-scratch',
      nativeChatScratchFolderName('fresh-session')
    )

    for (const dir of [activeScratch, orphanScratch, gitScratch, freshScratch]) {
      await mkdir(dir, { recursive: true })
    }
    await writeFile(join(activeScratch, 'note.txt'), 'a'.repeat(100))
    await writeFile(join(orphanScratch, 'blob.bin'), 'b'.repeat(4096))
    await mkdir(join(gitScratch, 'repo', '.git'), { recursive: true })
    await writeFile(join(gitScratch, 'repo', 'work.ts'), 'c'.repeat(512))
    await writeFile(join(freshScratch, 'recent.txt'), 'd'.repeat(512))

    const oldScratchTime = NOW - SCRATCH_RETENTION_MS - 60_000
    await touch(activeScratch, oldScratchTime)
    await touch(orphanScratch, oldScratchTime)
    await touch(gitScratch, oldScratchTime)
    await touch(freshScratch, NOW - 60_000)

    const crashDir = join(userDataPath, 'Crashpad', 'completed')
    await mkdir(crashDir, { recursive: true })
    const oldDump = join(crashDir, 'old.dmp')
    const freshDump = join(crashDir, 'fresh.dmp')
    await writeFile(oldDump, 'x'.repeat(2048))
    await writeFile(freshDump, 'y'.repeat(1024))
    await touch(oldDump, NOW - CRASH_DUMP_RETENTION_MS - 60_000)
    await touch(freshDump, NOW - 60_000)

    const logsDir = join(userDataPath, 'logs')
    await mkdir(logsDir, { recursive: true })
    const rotatedLog = join(logsDir, 'main.trace.ndjson.1')
    const liveLog = join(logsDir, 'main.trace.ndjson')
    await writeFile(rotatedLog, 'l'.repeat(1024))
    await writeFile(liveLog, 'live')
    await touch(rotatedLog, NOW - ROTATED_LOG_RETENTION_MS - 60_000)
    await touch(liveLog, NOW - ROTATED_LOG_RETENTION_MS - 60_000)

    const diagLog = join(userDataPath, 'cookie-import-diag.log')
    const diagSize = MAX_COOKIE_DIAG_LOG_BYTES + 128
    await writeFile(diagLog, Buffer.alloc(diagSize, 65))

    const result = await sweepDisposableAppStorage({
      userDataPath,
      activeSessionIds: new Set([activeId]),
      now: NOW,
      prunePnpmStore: false
    })

    expect(result).toEqual({ removed: 4, freedBytes: 4096 + 2048 + 1024 + diagSize })
    expect(await exists(orphanScratch)).toBe(false)
    expect(await exists(activeScratch)).toBe(true)
    expect(await exists(gitScratch)).toBe(true)
    expect(await exists(freshScratch)).toBe(true)
    expect(await exists(oldDump)).toBe(false)
    expect(await exists(freshDump)).toBe(true)
    expect(await exists(rotatedLog)).toBe(false)
    expect(await exists(liveLog)).toBe(true)
    expect((await stat(diagLog)).size).toBe(0)
  })

  it('fails closed on chat-scratch when active session IDs are unavailable', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-app-storage-fail-closed-'))
    tempDirs.push(userDataPath)

    const orphanScratch = join(
      userDataPath,
      'chat-scratch',
      nativeChatScratchFolderName('orphan-session')
    )
    await mkdir(orphanScratch, { recursive: true })
    await writeFile(join(orphanScratch, 'blob.bin'), 'b'.repeat(1024))
    await touch(orphanScratch, NOW - SCRATCH_RETENTION_MS - 60_000)

    const result = await sweepDisposableAppStorage({
      userDataPath,
      activeSessionIds: null,
      now: NOW,
      prunePnpmStore: false
    })

    expect(result).toEqual({ removed: 0, freedBytes: 0 })
    expect(await exists(orphanScratch)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'rejects symlinked storage directories pointing outside userData',
    async () => {
      const userDataPath = await mkdtemp(join(tmpdir(), 'orca-app-storage-symlink-'))
      const externalDir = await mkdtemp(join(tmpdir(), 'orca-app-storage-external-'))
      tempDirs.push(userDataPath, externalDir)

      const externalLog = join(externalDir, 'important.log.1')
      await writeFile(externalLog, 'keep-me')
      await touch(externalLog, NOW - ROTATED_LOG_RETENTION_MS - 60_000)
      await symlink(externalDir, join(userDataPath, 'logs'))

      const result = await sweepDisposableAppStorage({
        userDataPath,
        activeSessionIds: new Set(),
        now: NOW,
        prunePnpmStore: false
      })

      expect(result).toEqual({ removed: 0, freedBytes: 0 })
      expect(await exists(externalLog)).toBe(true)
    }
  )

  it('preserves deeply nested git checkouts inside aged orphaned scratch folders', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-app-storage-deep-git-'))
    tempDirs.push(userDataPath)

    const deepGitScratch = join(
      userDataPath,
      'chat-scratch',
      nativeChatScratchFolderName('deep-git-session')
    )
    await mkdir(join(deepGitScratch, 'group', 'repo', '.git'), { recursive: true })
    await writeFile(join(deepGitScratch, 'group', 'repo', 'work.ts'), 'export const x = 1')
    await touch(deepGitScratch, NOW - SCRATCH_RETENTION_MS - 60_000)

    const result = await sweepDisposableAppStorage({
      userDataPath,
      activeSessionIds: new Set(),
      now: NOW,
      prunePnpmStore: false
    })

    expect(result).toEqual({ removed: 0, freedBytes: 0 })
    expect(await exists(deepGitScratch)).toBe(true)
  })
})
