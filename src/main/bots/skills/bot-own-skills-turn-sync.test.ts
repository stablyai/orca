import type * as FsModule from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const watchControl = vi.hoisted(
  (): {
    failAttach: boolean
    lastWatcher: FsModule.FSWatcher | null
    notify?: FsModule.WatchListener<string>
  } => ({
    failAttach: false,
    lastWatcher: null
  })
)

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof FsModule>()
  return {
    ...actual,
    watch(
      dir: FsModule.PathLike,
      options: FsModule.WatchOptionsWithStringEncoding,
      listener: FsModule.WatchListener<string>
    ) {
      if (watchControl.failAttach) {
        throw Object.assign(new Error('watch unavailable'), { code: 'EMFILE' })
      }
      // FSEvents can delay or coalesce edits. Feed the Windows test its edits directly on macOS.
      const simulated = process.platform === 'darwin'
      const watcher = actual.watch(dir, options, simulated ? undefined : listener)
      watchControl.notify = simulated ? listener : undefined
      watchControl.lastWatcher = watcher
      return watcher
    }
  }
})

import {
  getAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { initDataPath } from '../../persistence/loading-store/user-data-path'
import { isWindowsAccessOnlyStat } from './bot-own-skills-watch'
import { createBotSkillsWatchEntry } from './bot-own-skills-watch-store'

describe('mid-chat own-skill copy sync on Windows Antigravity', () => {
  let root: string
  let previousEnv: AppEnvironment
  const disposers: (() => void)[] = []

  beforeEach(async () => {
    watchControl.failAttach = false
    watchControl.lastWatcher = null
    previousEnv = getAppEnvironment()
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skills-turn-sync-'))
    const userData = join(root, 'userData')
    await mkdir(userData, { recursive: true })
    setAppEnvironment({ ...previousEnv, getPath: () => userData, getAppPath: () => userData })
    initDataPath()
  })

  afterEach(async () => {
    while (disposers.length > 0) {
      disposers.pop()?.()
    }
    watchControl.failAttach = false
    watchControl.lastWatcher = null
    watchControl.notify = undefined
    setAppEnvironment(previousEnv)
    initDataPath()
    await rm(root, { recursive: true, force: true })
  })

  it('drops Windows access-only reads without losing post-attach writes or looping on future mtimes', () => {
    const entry = createBotSkillsWatchEntry('bot-win-filter', '/tmp/bot')
    const attach = 1_800_000_000_000_000_000n
    entry.attachedAtNs = attach
    const stat = (times: { mtimeNs: bigint; ctimeNs: bigint; atimeNs: bigint; size?: bigint }) => ({
      isFile: () => true,
      isDirectory: () => false,
      dev: 1n,
      ino: 42n,
      size: times.size ?? 100n,
      mtimeNs: times.mtimeNs,
      ctimeNs: times.ctimeNs,
      atimeNs: times.atimeNs
    })

    // Pre-attach file read or delayed NTFS metadata flush (atime === ctime): dropped on first sight and repeat reads.
    const pre = attach - 100_000_000n
    const now = attach + 10_000_000n
    const futureMtime = attach + 60_000_000_000n
    const preRead = stat({ mtimeNs: futureMtime, ctimeNs: pre, atimeNs: attach + 1_000_000n })
    expect(isWindowsAccessOnlyStat(entry, 'a\\SKILL.md', preRead, now)).toBe(true)
    expect(isWindowsAccessOnlyStat(entry, 'a\\SKILL.md', preRead, now)).toBe(true)
    const preNtfsFlush = stat({ mtimeNs: pre, ctimeNs: pre, atimeNs: pre })
    expect(isWindowsAccessOnlyStat(entry, 'flush\\SKILL.md', preNtfsFlush, now)).toBe(true)

    // Backward wall-clock step or missing ctime (FAT/exFAT 0n or libuv's 1240428288s wrap): never dropped.
    expect(isWindowsAccessOnlyStat(entry, 'clock\\SKILL.md', preRead, attach - 50_000_000n)).toBe(
      false
    )
    const zeroCtime = stat({ mtimeNs: pre, ctimeNs: 0n, atimeNs: attach + 1_000_000n })
    expect(isWindowsAccessOnlyStat(entry, 'fat0\\SKILL.md', zeroCtime, now)).toBe(false)
    expect(isWindowsAccessOnlyStat(entry, 'fat0\\SKILL.md', zeroCtime, now)).toBe(false)
    const wrappedFatCtime = stat({
      mtimeNs: attach + 5_000_000n,
      ctimeNs: 1_240_428_288_000_000_000n,
      atimeNs: attach + 6_000_000n
    })
    expect(isWindowsAccessOnlyStat(entry, 'fat32\\SKILL.md', wrappedFatCtime, now)).toBe(false)
    expect(isWindowsAccessOnlyStat(entry, 'fat32\\SKILL.md', wrappedFatCtime, now)).toBe(false)

    // Unseen file written in place after attach and immediately read before lstat runs: never dropped.
    const postWrite = attach + 5_000_000n
    const postWriteThenRead = stat({
      mtimeNs: postWrite,
      ctimeNs: postWrite,
      atimeNs: postWrite + 1_000_000n
    })
    expect(
      isWindowsAccessOnlyStat(entry, 'b\\note.txt', postWriteThenRead, postWrite + 3_000_000n)
    ).toBe(false)
    // Same-tick same-size rewrite whose lstat lands >20 ms later is still kept even if read in between.
    const lateRewriteRead = stat({
      mtimeNs: postWrite,
      ctimeNs: postWrite,
      atimeNs: postWrite + 24_000_000n
    })
    expect(
      isWindowsAccessOnlyStat(entry, 'b\\note.txt', lateRewriteRead, postWrite + 25_000_000n)
    ).toBe(false)
    // Post-attach delayed NTFS flush (atime === ctime) once prior.seenAtNs is past the 20 ms tick is dropped.
    const postFlush = stat({ mtimeNs: postWrite, ctimeNs: postWrite, atimeNs: postWrite })
    expect(isWindowsAccessOnlyStat(entry, 'c\\note.txt', postFlush, postWrite + 25_000_000n)).toBe(
      false
    )
    expect(isWindowsAccessOnlyStat(entry, 'c\\note.txt', postFlush, postWrite + 30_000_000n)).toBe(
      true
    )
    // Later-tick pure read (including duplicate events) is dropped.
    const laterNow = postWrite + 40_000_000n
    const laterRead = stat({
      mtimeNs: postWrite,
      ctimeNs: postWrite,
      atimeNs: postWrite + 30_000_000n
    })
    expect(isWindowsAccessOnlyStat(entry, 'b\\note.txt', laterRead, laterNow)).toBe(true)
    expect(isWindowsAccessOnlyStat(entry, 'b\\note.txt', laterRead, laterNow)).toBe(true)
    // Subsequent edit with changed size/mtime triggers again.
    const edited = stat({
      size: 105n,
      mtimeNs: postWrite + 50_000_000n,
      ctimeNs: postWrite + 50_000_000n,
      atimeNs: postWrite + 60_000_000n
    })
    expect(isWindowsAccessOnlyStat(entry, 'b\\note.txt', edited, postWrite + 60_000_000n)).toBe(
      false
    )
  })
})
