import type * as FsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../lib/worktree-background-fs-semaphore'
import { readWorktreeStats } from '../workspaces/watchers/stat-worker/worktree-stat-client'
import { notifyMainWindowFocused } from '../window/visibility/main-window-visibility'
import { lookAfterDriveMounted, watchForPathAvailability } from './path-availability-watch'

const looks = vi.hoisted((): Record<'took' | 'startedAt', number[]> => ({
  took: [],
  startedAt: []
}))
const drive = vi.hoisted(
  (): { connected: boolean; storeAway: boolean; hangingReads: (() => void)[] } => ({
    connected: false,
    storeAway: false,
    hangingReads: []
  })
)
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof FsPromises>()),
  realpath: async (path: string) => {
    if (path.includes('store') && drive.storeAway) {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    }
    return path.replace('link', 'project')
  },
  readFile: async (path: string) => {
    if (path === join('/mnt/worktree', '.git')) {
      return `gitdir: ${join('/mnt/project', '.git', 'worktrees', 'w')}`
    }
    if (path === join('/mnt/checkout', '.git')) {
      return `gitdir: ${join('/mnt/store', 'project.git')}`
    }
    if (path.startsWith(join('/mnt/on-hung-'))) {
      return `gitdir: ${join('/mnt/hung', path.replaceAll(/\D/g, ''))}`
    }
    if (path.startsWith(join('/mnt/hung'))) {
      await new Promise<void>((resolve) => drive.hangingReads.push(resolve))
    }
    if (path === join('/mnt/project', '.git', 'worktrees', 'w', 'commondir')) {
      return '../..'
    }
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  },
  stat: async (path: string) => {
    if (drive.connected && !(path.includes('store') && drive.storeAway)) {
      return { isDirectory: () => true }
    }
    looks.startedAt.push(Date.now())
    vi.setSystemTime(Date.now() + (looks.took.shift() ?? 0))
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
}))

afterEach(() => {
  vi.useRealTimers()
  drive.connected = false
  drive.storeAway = false
  looks.startedAt = []
})

const gitScan = (ms: number): Promise<number> =>
  withBackgroundWorktreeFsSlot(
    async () => {
      const startedAt = Date.now()
      // ast-grep-ignore: test-no-real-time-wait -- fake timers, no real wait
      await new Promise((resolve) => setTimeout(resolve, ms))
      return startedAt
    },
    { priority: BACKGROUND_WORKTREE_FS_PRIORITY.background }
  )

// A returning drive or project stayed away for up to a minute after looks slowed by a busy computer.
it('looks less often only after two looks in a row that took 10 seconds', async () => {
  vi.useFakeTimers({ now: 0 })
  looks.took = [3_000, 3_000, 12_000, 12_000]
  const stop = watchForPathAvailability('/mnt/gone', () => {})
  await vi.advanceTimersByTimeAsync(90_000)
  stop()
  const pauses = looks.startedAt.slice(1).map((at, i) => at - looks.startedAt[i])
  expect(pauses[0]).toBeLessThanOrEqual(4_500)
  expect(pauses[2]).toBeLessThanOrEqual(16_000)
  expect(pauses[1]).toBeLessThanOrEqual(7_000)
  expect(pauses[3]).toBeGreaterThanOrEqual(60_000)
})

// An unplugged drive woke Orca every second for as long as it was away.
it('looks less often at paths that stay away, and at once after a newer one or a signal', async () => {
  vi.useFakeTimers({ now: 5_000_000 })
  const looksWithin = async (ms: number): Promise<number> => {
    looks.startedAt = []
    await vi.advanceTimersByTimeAsync(ms)
    return looks.startedAt.length
  }
  const stopOld = watchForPathAvailability('/mnt/old', () => {})
  expect(await looksWithin(30_000)).toBeGreaterThanOrEqual(29)
  await looksWithin(150_000)
  expect(await looksWithin(60_000)).toBe(12)

  const stopNew = watchForPathAvailability('/mnt/new', () => {})
  expect(await looksWithin(10_000)).toBeGreaterThanOrEqual(20)
  stopNew()
  await looksWithin(180_000)
  notifyMainWindowFocused()
  expect(await looksWithin(1_000)).toBeGreaterThanOrEqual(1)

  looks.took = [12_000, 12_000]
  await looksWithin(30_000)
  expect(await looksWithin(10_000)).toBe(0)
  lookAfterDriveMounted()
  expect(await looksWithin(1)).toBe(1)
  stopOld()
})

// Missing projects on a slow drive held back branch changes of healthy projects for up to 13 seconds.
it('lets a Git scan go before looks that already wait, but never keeps the looks away', async () => {
  vi.useFakeTimers({ now: 1_000_000 })
  const stopFirst = watchForPathAvailability('/mnt/first', () => {})
  await vi.advanceTimersByTimeAsync(1)
  stopFirst()
  looks.startedAt = []

  const running = [gitScan(1_000), gitScan(3_000)]
  const stops = Array.from({ length: 12 }, (_, i) =>
    watchForPathAvailability(`/mnt/gone-${i}`, () => {})
  )
  await vi.advanceTimersByTimeAsync(500)
  const late = gitScan(1_000)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(looks.startedAt).toEqual([])
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await late).toBe(1_001_001)
  await Promise.all(running)

  let scanning = true
  const scanForever = async (): Promise<void> => {
    while (scanning) {
      await gitScan(1_000)
    }
  }
  const scans = Array.from({ length: 6 }, scanForever)
  await vi.advanceTimersByTimeAsync(2_000)
  looks.startedAt = []
  await vi.advanceTimersByTimeAsync(60_000)
  const looksWhileScanning = looks.startedAt.length
  scanning = false
  stops.forEach((stop) => stop())
  await vi.advanceTimersByTimeAsync(5_000)
  await Promise.all(scans)
  expect(looksWhileScanning).toBeGreaterThanOrEqual(5)
  expect(looksWhileScanning).toBeLessThanOrEqual(7)
})

const lookAtGit = (gitDir: string) =>
  readWorktreeStats({
    type: 'git-primary',
    owner: 1,
    commonDirPath: gitDir,
    statusRefPaths: [],
    includePrimary: true
  })
const seesGit = async (gitDir: string): Promise<boolean> => {
  await lookAtGit(gitDir)
  const seen = await readWorktreeStats({ type: 'directory', path: join(gitDir, 'worktrees') })
  return seen.type === 'directory' && seen.exists
}

// Git status missed a returned folder for over half a minute when it had left again between two Git looks.
it.each([
  ['a link to the project', '/mnt/link'],
  ['a linked worktree', '/mnt/worktree']
])('starts the Git waits again when %s was back between two Git looks', async (_name, folder) => {
  vi.useFakeTimers({ now: 2_000_000 })
  const gitDir = join('/mnt/project', '.git')
  await lookAtGit(gitDir)
  await vi.advanceTimersByTimeAsync(5_000)
  await lookAtGit(gitDir)

  const back = vi.fn()
  watchForPathAvailability(folder, back)
  drive.connected = true
  await vi.advanceTimersByTimeAsync(1_000)
  expect(back).toHaveBeenCalledOnce()
  drive.connected = false
  await lookAtGit(gitDir)
  drive.connected = true
  await vi.advanceTimersByTimeAsync(5_000)
  expect(await seesGit(gitDir)).toBe(true)
})

// Looks at a drive that is still away can hang; another drive's return must not make them more frequent.
it('keeps waiting for a Git folder on a drive that is still away', async () => {
  vi.useFakeTimers({ now: 3_000_000 })
  const gitDir = join('/mnt/store', 'project.git')
  await lookAtGit(gitDir)
  await vi.advanceTimersByTimeAsync(5_000)
  await lookAtGit(gitDir)

  const back = vi.fn()
  watchForPathAvailability('/mnt/checkout', back)
  drive.storeAway = true
  drive.connected = true
  await vi.advanceTimersByTimeAsync(1_000)
  expect(back).toHaveBeenCalledOnce()
  await lookAtGit(gitDir)
  drive.storeAway = false
  await vi.advanceTimersByTimeAsync(6_000)
  expect(await seesGit(gitDir)).toBe(false)
  await vi.advanceTimersByTimeAsync(4_000)
  expect(await seesGit(gitDir)).toBe(true)
})

// Node has 4 threads for files: four such reads stopped every file read and Git update in Orca for good.
it('keeps a thread free when many folders return whose Git folder is on a hung drive', async () => {
  vi.useFakeTimers({ now: 4_000_000 })
  await lookAtGit(join('/mnt/other', '.git'))
  const back = vi.fn()
  for (let i = 0; i < 6; i++) {
    watchForPathAvailability(`/mnt/on-hung-${i}`, back)
  }
  drive.connected = true
  await vi.advanceTimersByTimeAsync(60_000)
  const hanging = drive.hangingReads.length
  while (drive.hangingReads.length > 0) {
    drive.hangingReads.splice(0).forEach((end) => end())
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(back).toHaveBeenCalled()
  expect(hanging).toBeGreaterThan(0)
  expect(hanging).toBeLessThanOrEqual(3)
})
