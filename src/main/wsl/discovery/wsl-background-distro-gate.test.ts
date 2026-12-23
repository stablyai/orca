import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type * as DistroCatalog from './distro-catalog'
import {
  isWslDistroRunningForBackgroundWork,
  noteWslDistroMayHaveStopped,
  onWslDistroGateNote,
  settledWslRunningReadAnchor,
  type WslDistroGateNote,
  WSL_STOP_CONFIRM_MAX_WAIT_MS,
  WSL_STOP_SETTLE_MS
} from './wsl-background-distro-gate'
import { resolveRunningWslDistros } from './wsl-running-distro-cache'
import { runAsWslUserAct } from '../filesystem/wsl-unc-access-gate'
import { blockedWslDistroForPath } from '../filesystem/wsl-path-blocked-distro'
import { EXIT_SETTLE_MS } from '../orcad/wsl-orcad-liveness-evidence'

const wsl = vi.hoisted((): { listed: string[]; lists: number; held: Promise<void> | null } => ({
  listed: [],
  lists: 0,
  held: null
}))
// Only wsl.exe is faked: the running-list cache, its anchors and the gate's notes are real.
vi.mock('./distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) =>
    resolveRunningWslDistros(async () => {
      wsl.lists += 1
      await wsl.held
      return [...wsl.listed]
    }, options)
}))

describe('settledWslRunningReadAnchor', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // An epoch-ms anchor on the performance.now() clock once spun a 1 ms timer loop forever.
  it('waits no longer than a settle window for an anchor from the wrong clock', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance', 'Date'] })
    let settled = false
    void settledWslRunningReadAnchor('Ubuntu', Date.now()).then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(WSL_STOP_SETTLE_MS + 1)
    expect(settled).toBe(true)
  })

  // A liveness read after an exit legitimately asks for a start inside the coming settle window.
  it('still waits for a near-future anchor within the settle window', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
    let settled = false
    void settledWslRunningReadAnchor('Ubuntu', performance.now() + 100).then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(50)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(60)
    expect(settled).toBe(true)
  })

  // Liveness anchors a read at exit + EXIT_SETTLE_MS; a larger window would be clamped short silently.
  it('allows a settle window as long as the orcad liveness one', () => {
    expect(EXIT_SETTLE_MS).toBeLessThanOrEqual(WSL_STOP_SETTLE_MS)
  })
})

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

  it('waits out a second death noted while it waited on the first', async () => {
    wsl.listed = ['TwiceStopped']
    noteWslDistroMayHaveStopped('TwiceStopped')
    await vi.advanceTimersByTimeAsync(2_000)
    const answer = backgroundRead('TwiceStopped')
    await vi.advanceTimersByTimeAsync(2_000)
    noteWslDistroMayHaveStopped('TwiceStopped')
    // 5.1 s after the first death, 1.1 s after the second: still inside the second's window.
    await vi.advanceTimersByTimeAsync(1_100)
    expect(answer()).toBeUndefined()
    wsl.listed = []
    await vi.advanceTimersByTimeAsync(5_000)
    expect(answer()).toBe(false)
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

  it('gives up as unverifiable once a crash-looping link keeps moving the window on', async () => {
    wsl.listed = ['CrashLooping']
    noteWslDistroMayHaveStopped('CrashLooping')
    await vi.advanceTimersByTimeAsync(1_000)
    const answer = backgroundRead('CrashLooping')
    // The link dies again every 3 s while WSL keeps listing the distro.
    for (let elapsed = 0; elapsed < 12_000; elapsed += 3_000) {
      await vi.advanceTimersByTimeAsync(3_000)
      noteWslDistroMayHaveStopped('CrashLooping')
    }
    expect(answer()).toBeUndefined()
    for (let elapsed = 0; elapsed < 6_000; elapsed += 3_000) {
      await vi.advanceTimersByTimeAsync(3_000)
      noteWslDistroMayHaveStopped('CrashLooping')
    }
    // Within the 15 s cap of its first read: not running, for background work.
    expect(answer()).toBe(false)
    wsl.listed = []
    await vi.advanceTimersByTimeAsync(WSL_STOP_CONFIRM_MAX_WAIT_MS)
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

  it('keeps a running answer when a user act on the healthy distro settles mid-probe', async () => {
    wsl.listed = ['Healthy']
    let answerProbe: () => void = () => {}
    wsl.held = new Promise<void>((resolve) => (answerProbe = resolve))
    wsl.lists = 0
    const answer = backgroundRead('Healthy')
    await vi.advanceTimersByTimeAsync(100)
    // An Explorer expand of the distro starts and settles while the probe is in flight.
    await runAsWslUserAct('Healthy', async () => {})
    await vi.advanceTimersByTimeAsync(100)
    wsl.held = null
    answerProbe()
    await vi.advanceTimersByTimeAsync(0)
    expect(answer()).toBe(true)
    expect(wsl.lists).toBe(1)
  })

  // QA: 20 Explorer expands and file opens in ~28 s listed every ~4 s; each settled act voided the lease.
  it('lists at most once per lease for a burst of user acts on a running distro', async () => {
    const repo = '\\\\wsl.localhost\\Busy\\repo'
    wsl.listed = ['Busy']
    await vi.advanceTimersByTimeAsync(20_000)
    wsl.lists = 0
    for (let act = 0; act < 20; act += 1) {
      // The act itself, then the background Git refresh or read it sets off.
      await runAsWslUserAct('Busy', async () => {})
      expect(await blockedWslDistroForPath(repo)).toBeNull()
      await vi.advanceTimersByTimeAsync(1_400)
    }
    // 28 s of acts: one list per 15 s lease, never one per act.
    expect(wsl.lists).toBeLessThanOrEqual(2)

    // A link dying mid-burst still voids the earlier proof: the next read lists and sees the stop.
    noteWslDistroMayHaveStopped('Busy')
    wsl.listed = []
    wsl.lists = 0
    const blocked = blockedWslDistroForPath(repo)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await blocked).toEqual({ distro: 'Busy', state: 'stopped' })
    expect(wsl.lists).toBe(1)
  })

  // `exit 1` in a bridge pane, reported by its guest shell, is no sign the distro is stopping.
  it('waits only the settle window after an exit the guest shell reported', async () => {
    wsl.listed = ['ShellExited']
    noteWslDistroMayHaveStopped('ShellExited', { shellExit: true })
    wsl.lists = 0
    const answer = backgroundRead('ShellExited')
    await vi.advanceTimersByTimeAsync(WSL_STOP_SETTLE_MS + 1)
    expect(answer()).toBe(true)
    expect(wsl.lists).toBe(1)
  })

  // The session scanner worker replays these notes into its own gate.
  it('tells note listeners which stop was a reported shell exit', () => {
    const notes: WslDistroGateNote[] = []
    const unsubscribe = onWslDistroGateNote((note) => notes.push(note))
    noteWslDistroMayHaveStopped('Noted', { shellExit: true })
    noteWslDistroMayHaveStopped('Noted')
    unsubscribe()
    expect(notes).toEqual([
      { kind: 'stopped', distro: 'Noted', shellExit: true },
      { kind: 'stopped', distro: 'Noted' }
    ])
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
})
