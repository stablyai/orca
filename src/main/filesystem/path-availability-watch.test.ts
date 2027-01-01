import { EventEmitter } from 'node:events'
import type * as FsPromises from 'node:fs/promises'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../lib/worktree-background-fs-semaphore'
import type * as WorkerThreadSpawn from '../worker-threads/worker-thread-spawn'
import { readWorktreeStats } from '../workspaces/watchers/stat-worker/worktree-stat-client'
import { lookForMissingPathsSoon, watchForPathAvailability } from './path-availability-watch'

const looks = vi.hoisted((): Record<'took' | 'startedAt', number[]> => ({
  took: [],
  startedAt: []
}))
const drive = vi.hoisted(
  (): {
    connected: boolean
    storeAway: boolean
    hangingReads: (() => void)[]
    duringLook?: () => void
  } => ({ connected: false, storeAway: false, hangingReads: [] })
)
const hangingRead = vi.hoisted(
  () => () => new Promise<void>((resolve) => drive.hangingReads.push(resolve))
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
      return `gitdir: ${join('/mnt/healthy/worktrees', path.replaceAll(/\D/g, ''))}`
    }
    if (path.startsWith(join('/mnt/healthy/worktrees'))) {
      await hangingRead()
    }
    if (path === join('/mnt/project', '.git', 'worktrees', 'w', 'commondir')) {
      return '../..'
    }
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  },
  stat: async (path: string) => {
    if (drive.connected && path.startsWith(join('/mnt/healthy/worktrees'))) {
      await hangingRead()
    }
    if (drive.connected && !(path.includes('store') && drive.storeAway)) {
      return { isDirectory: () => true }
    }
    looks.startedAt.push(Date.now())
    drive.duringLook?.()
    vi.setSystemTime(Date.now() + (looks.took.shift() ?? 0))
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
}))

// Real threads do not follow fake timers; the looks' own thread is covered by the performance test.
vi.mock('../worker-threads/worker-thread-spawn', async (original) => ({
  ...(await original<typeof WorkerThreadSpawn>()),
  spawnWorkerThread: () => {
    const looker = new EventEmitter()
    return Object.assign(looker, {
      unref: () => {},
      terminate: async () => 0,
      postMessage: (path: string) =>
        void stat(path).then(
          () => looker.emit('message', 'directory'),
          () => looker.emit('message', null)
        )
    })
  }
}))

afterEach(() => {
  vi.useRealTimers()
  drive.connected = false
  drive.storeAway = false
  drive.duringLook = undefined
  looks.startedAt = []
})

const gitScan = (ms: number): Promise<void> =>
  withBackgroundWorktreeFsSlot(
    // ast-grep-ignore: test-no-real-time-wait -- fake timers, no real wait
    () => new Promise((resolve) => setTimeout(resolve, ms)),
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
  lookForMissingPathsSoon()
  expect(await looksWithin(1_000)).toBeGreaterThanOrEqual(1)

  looks.took = [12_000, 12_000]
  await looksWithin(30_000)
  expect(await looksWithin(10_000)).toBe(0)
  lookForMissingPathsSoon()
  expect(await looksWithin(1)).toBe(1)
  stopOld()
})

// A drive that returned during a slow look was noticed a minute later.
it('looks exactly once more when signals arrive during a slow look', async () => {
  vi.useFakeTimers({ now: 6_000_000 })
  looks.took = [12_000, 12_000, 12_000]
  drive.duringLook = () => {
    if (looks.startedAt.length === 2) {
      lookForMissingPathsSoon()
      lookForMissingPathsSoon()
    }
  }
  const stop = watchForPathAvailability('/mnt/slow', () => {})
  await vi.advanceTimersByTimeAsync(50_000)
  stop()
  expect(looks.startedAt).toHaveLength(3)
  expect(looks.startedAt[2] - looks.startedAt[1]).toBeLessThan(12_010)
})

// The last of twelve returned folders waited two minutes while Git scans were always running.
it('finds the last of many waiting folders while Git scans never stop', async () => {
  vi.useFakeTimers({ now: 1_000_000 })
  const back = vi.fn()
  const stops = Array.from({ length: 12 }, (_, i) =>
    watchForPathAvailability(`/mnt/gone-${i}`, i === 11 ? back : () => {})
  )
  let scanning = true
  const scans = Array.from({ length: 6 }, async () => {
    while (scanning) {
      await gitScan(1_000)
    }
  })
  await vi.advanceTimersByTimeAsync(30_000)
  drive.connected = true
  await vi.advanceTimersByTimeAsync(10_000)
  expect(back).toHaveBeenCalledOnce()
  scanning = false
  stops.forEach((stop) => stop())
  await vi.advanceTimersByTimeAsync(5_000)
  await Promise.all(scans)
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
  const back = vi.fn()
  for (let i = 0; i < 6; i++) {
    await lookAtGit(join('/mnt/healthy/worktrees', `${i}`))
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

// The Git scan of a healthy project waited for a hung Git folder that lies inside it.
it('scans a healthy project while another Git folder below it hangs', async () => {
  vi.useFakeTimers({ now: 7_000_000 })
  await lookAtGit(join('/mnt/healthy/worktrees', '7'))
  drive.connected = true
  watchForPathAvailability('/mnt/on-hung-7', () => {})
  await vi.advanceTimersByTimeAsync(10_000)
  const hanging = drive.hangingReads.length
  const scanned = vi.fn()
  const scan = lookAtGit(join('/mnt/healthy', '.git')).then(scanned)
  await vi.advanceTimersByTimeAsync(1_000)
  const scannedWhileHanging = scanned.mock.calls.length
  drive.hangingReads.splice(0).forEach((end) => end())
  await vi.advanceTimersByTimeAsync(1_000)
  await scan
  expect(hanging).toBe(1)
  expect(scannedWhileHanging).toBe(1)
})

// One more read on a hung drive took the last thread for files: Orca opened no file until it ended.
it('does not read a Git folder that never went missing', async () => {
  vi.useFakeTimers({ now: 8_000_000 })
  await lookAtGit(join('/mnt/other', '.git'))
  drive.connected = true
  const back = vi.fn()
  watchForPathAvailability('/mnt/on-hung-8', back)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(back).toHaveBeenCalledOnce()
  expect(drive.hangingReads).toHaveLength(0)
})
