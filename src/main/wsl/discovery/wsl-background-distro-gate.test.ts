import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type * as DistroCatalog from './distro-catalog'
import {
  deferUntilWslDistroRunning,
  isWslDistroRunningForBackgroundWork,
  readWslDistroRunningState,
  noteWslDistroMayHaveStopped,
  WSL_STOP_SETTLE_MS
} from './wsl-background-distro-gate'
import { signalWslDistroLaunched } from './wsl-distro-launch-signal'
import { forwardWslDistroStarts, receiveWslDistroStart } from './wsl-distro-start-relay'
import { resolveRunningWslDistros } from './wsl-running-distro-cache'
import { noteActiveWslUserActLaunched } from './wsl-user-act-scope'
import { runAsWslUserAct } from '../filesystem/wsl-unc-access-gate'

const wsl = vi.hoisted(
  (): {
    listed: string[]
    lists: number
    held: Promise<void> | null
    failures: Error[]
  } => ({
    listed: [],
    failures: [],
    lists: 0,
    held: null
  })
)
// Only wsl.exe is faked: the running-list cache, its anchors and the gate's notes are real.
vi.mock('./distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) =>
    resolveRunningWslDistros(async () => {
      wsl.lists += 1
      await wsl.held
      const failure = wsl.failures.shift()
      if (failure) {
        throw failure
      }
      return [...wsl.listed]
    }, options)
}))

// One fake clock for the whole block: the running-list cache outlives a test and answers by probe start.
describe('a list naming a distro right after a link into it died', () => {
  const platform = process.platform

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })

  afterAll(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    vi.useRealTimers()
  })

  /** Starts a background running read now; `answer()` is undefined until it settles. */
  function backgroundRead(distro: string): () => boolean | undefined {
    let answer: boolean | undefined
    void isWslDistroRunningForBackgroundWork(distro).then((running) => (answer = running))
    return () => answer
  }

  // `wsl -t` takes seconds and WSL lists the distro until it is done; an exec then boots it again.
  it('counts for background work as running only from the confirm window on', async () => {
    wsl.listed = ['Terminating']
    noteWslDistroMayHaveStopped('Terminating')
    await vi.advanceTimersByTimeAsync(2_000)

    wsl.lists = 0
    const answer = backgroundRead('Terminating')
    await vi.advanceTimersByTimeAsync(0)
    // A list at 2 s still names it: not running yet.
    expect(wsl.lists).toBe(1)
    expect(answer()).toBeUndefined()
    // The terminate finishes before the confirm window ends.
    wsl.listed = []
    await vi.advanceTimersByTimeAsync(3_100)
    expect(answer()).toBe(false)

    wsl.listed = ['Restarted']
    noteWslDistroMayHaveStopped('Restarted')
    await vi.advanceTimersByTimeAsync(6_000)
    wsl.lists = 0
    const restarted = backgroundRead('Restarted')
    await vi.advanceTimersByTimeAsync(0)
    // A list at 6 s naming it: running, from that one list.
    expect(restarted()).toBe(true)
    expect(wsl.lists).toBe(1)
  })

  // A list that omits the distro notes the stop when it lands, which can be past a reader's anchor.
  it('re-reads a list begun inside the settle window of a stop a list saw', async () => {
    wsl.listed = ['SeenStopped']
    await vi.advanceTimersByTimeAsync(0)
    expect(await isWslDistroRunningForBackgroundWork('SeenStopped')).toBe(true)
    await vi.advanceTimersByTimeAsync(6_000)
    noteWslDistroMayHaveStopped('SeenStopped')
    const answer = backgroundRead('SeenStopped')
    await vi.advanceTimersByTimeAsync(300)
    // Another reader's list at 300 ms omits it: the stop is seen, and noted at 300 ms.
    wsl.listed = []
    expect(await isWslDistroRunningForBackgroundWork('OtherDistro')).toBe(false)
    // WSL names it again for the list at 500 ms, inside that note's settle window.
    wsl.listed = ['SeenStopped']
    wsl.lists = 0
    await vi.advanceTimersByTimeAsync(200)
    expect(wsl.lists).toBe(1)
    expect(answer()).toBeUndefined()
    wsl.listed = []
    await vi.advanceTimersByTimeAsync(WSL_STOP_SETTLE_MS)
    expect(answer()).toBe(false)
  })

  /** A user act on `distro` from `startAt` to `settleAt` (ms from the death), which may throw. */
  async function actAcrossDeath(
    distro: string,
    startAt: number,
    settleAt: number,
    outcome: 'succeeds' | 'throws'
  ): Promise<() => boolean | undefined> {
    wsl.listed = [distro]
    let settle: () => void = () => {}
    const act = (): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        settle = outcome === 'succeeds' ? resolve : () => reject(new Error('act failed'))
      })
    let running: Promise<void> | null = null
    if (startAt < 0) {
      running = runAsWslUserAct(distro, act).catch(() => {})
      await vi.advanceTimersByTimeAsync(-startAt)
    }
    noteWslDistroMayHaveStopped(distro)
    if (startAt >= 0) {
      await vi.advanceTimersByTimeAsync(startAt)
      running = runAsWslUserAct(distro, act).catch(() => {})
    }
    await vi.advanceTimersByTimeAsync(settleAt - Math.max(startAt, 0))
    settle()
    await running
    await vi.advanceTimersByTimeAsync(200)
    const answer = backgroundRead(distro)
    await vi.advanceTimersByTimeAsync(0)
    return answer
  }

  it('keeps work deferred when termination interrupts a command without a stop note', async () => {
    wsl.listed = ['Unnoticed']
    let repairs = 0
    const cancel = deferUntilWslDistroRunning('Unnoticed', 'repair', () => repairs++)
    const dispose = forwardWslDistroStarts(receiveWslDistroStart)
    try {
      await expect(
        runAsWslUserAct('Unnoticed', async () => {
          throw new Error('terminated')
        })
      ).rejects.toThrow('terminated')
      await vi.advanceTimersByTimeAsync(0)
      expect(repairs).toBe(0)
      await vi.advanceTimersByTimeAsync(5_000)
      await isWslDistroRunningForBackgroundWork('Unnoticed')
      expect(repairs).toBe(1)
    } finally {
      dispose()
      cancel()
    }
  })

  it('tells the peer once about a start whose runner already signalled inside the act', async () => {
    const starts: string[] = []
    const dispose = forwardWslDistroStarts((distro, kind) => starts.push(`${kind} ${distro}`))
    try {
      await runAsWslUserAct('RunnerStart', async () => {
        noteActiveWslUserActLaunched('RunnerStart', { signaled: true })
        signalWslDistroLaunched('RunnerStart')
      })
      expect(starts.filter((start) => start.startsWith('launch'))).toEqual(['launch RunnerStart'])
    } finally {
      dispose()
    }
  })

  it('withholds a start interrupted by termination until a settled list proves a restart', async () => {
    const starts: string[] = []
    const dispose = forwardWslDistroStarts((distro, kind) => {
      if (kind === 'running') {
        starts.push(distro)
      }
    })
    try {
      await actAcrossDeath('Interrupted', -200, 500, 'throws')
      expect(starts).toEqual([])
      await vi.advanceTimersByTimeAsync(5_000)
      expect(starts).toEqual(['Interrupted'])
    } finally {
      dispose()
    }
  })

  it('tells the peer again about a run begun after a stop or a user launch, and only once', async () => {
    const starts: string[] = []
    const dispose = forwardWslDistroStarts((distro, kind) => {
      if (kind === 'running') {
        starts.push(distro)
      }
    })
    const settledList = async () => {
      await vi.advanceTimersByTimeAsync(6_000)
      await readWslDistroRunningState('Rerun', { startedAfter: performance.now() })
    }
    try {
      wsl.listed = ['Rerun']
      receiveWslDistroStart('Rerun', 'running')
      await settledList()
      expect(starts).toEqual([])

      noteWslDistroMayHaveStopped('Rerun')
      await settledList()
      await settledList()
      expect(starts).toEqual(['Rerun'])

      await runAsWslUserAct('Rerun', async () => {})
      await settledList()
      await settledList()
      expect(starts).toEqual(['Rerun', 'Rerun'])
    } finally {
      dispose()
    }
  })

  it('looks again for a peer start missing from the list that follows a failed one, and tells of a launch since', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    wsl.listed = []
    wsl.failures = [new Error('list failed')]
    let repairs = 0
    const starts: string[] = []
    const cancel = deferUntilWslDistroRunning('LateListed', 'repair', () => repairs++)
    const dispose = forwardWslDistroStarts((distro, kind) => starts.push(`${kind} ${distro}`))
    try {
      receiveWslDistroStart('LateListed', 'running')
      await vi.advanceTimersByTimeAsync(100)
      expect(repairs).toBe(0)
      wsl.listed = ['LateListed']
      await runAsWslUserAct('LateListed', async () => {})
      await vi.advanceTimersByTimeAsync(WSL_STOP_SETTLE_MS)
      expect(repairs).toBe(1)
      expect(starts).toEqual(['launch LateListed', 'running LateListed'])
    } finally {
      dispose()
      cancel()
    }
  })

  it('lets no user act begun before the death, nor one that failed, lift its window', async () => {
    // In flight during `wsl -t`, settled 0.5 s after the death, while WSL still lists the distro.
    expect((await actAcrossDeath('ActInFlight', -200, 500, 'succeeds'))()).toBeUndefined()
    expect((await actAcrossDeath('ActFailed', 100, 500, 'throws'))()).toBeUndefined()
    wsl.listed = []
    await vi.advanceTimersByTimeAsync(5_000)
  })

  it('lets a user act begun after the death that succeeded prove the distro started', async () => {
    expect((await actAcrossDeath('ActAfter', 100, 500, 'succeeds'))()).toBe(true)
  })

  it('keeps an earlier unreported stop in force across a later shell exit', async () => {
    wsl.listed = ['StopThenExit']
    noteWslDistroMayHaveStopped('StopThenExit')
    await vi.advanceTimersByTimeAsync(1_000)
    noteWslDistroMayHaveStopped('StopThenExit', { shellExit: true })
    const answer = backgroundRead('StopThenExit')
    await vi.advanceTimersByTimeAsync(WSL_STOP_SETTLE_MS + 1)
    // 1.5 s after the unreported stop: still inside its confirm window.
    expect(answer()).toBeUndefined()
    wsl.listed = []
    await vi.advanceTimersByTimeAsync(4_000)
    expect(answer()).toBe(false)
  })

  // Nothing reports a stop from outside Orca; the old list would let a usage read boot the distro.
  it('asks WSL again long after an earlier stop instead of trusting the old list', async () => {
    wsl.listed = ['StoppedOutside']
    noteWslDistroMayHaveStopped('StoppedOutside')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(await isWslDistroRunningForBackgroundWork('StoppedOutside')).toBe(true)

    wsl.listed = []
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await isWslDistroRunningForBackgroundWork('StoppedOutside')).toBe(false)
  })

  // A refused read holds back every terminal and file of the distro for the whole backoff.
  it('asks again at once when the output of an exited wsl.exe was lost, and only once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const lost = () =>
      Object.assign(new Error('stdout did not finish'), {
        code: 'ERR_ORCA_CHILD_STDOUT_DRAIN_INCOMPLETE'
      })
    const read = () => readWslDistroRunningState('Lost', { startedAfter: performance.now() })
    wsl.listed = ['Lost']
    wsl.failures = [lost()]
    wsl.lists = 0
    await expect(read()).resolves.toBe('running')
    expect(wsl.lists).toBe(2)

    await vi.advanceTimersByTimeAsync(10)
    wsl.failures = [lost(), lost()]
    await expect(read()).resolves.toBe('unverifiable')
    await expect(read()).resolves.toBe('unverifiable')
    expect(wsl.lists).toBe(4)
  })
})
