import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as DistroCatalog from './distro-catalog'
import {
  isWslDistroRunningForBackgroundWork,
  noteWslDistroMayHaveStopped,
  settledWslRunningReadAnchor,
  WSL_STOP_SETTLE_MS
} from './wsl-background-distro-gate'
import { resolveRunningWslDistros } from './wsl-running-distro-cache'
import { EXIT_SETTLE_MS } from '../orcad/wsl-orcad-liveness-evidence'

const wsl = vi.hoisted((): { listed: string[]; lists: number } => ({ listed: [], lists: 0 }))
// Only wsl.exe is faked: the running-list cache, its anchors and the gate's notes are real.
vi.mock('./distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) =>
    resolveRunningWslDistros(async () => {
      wsl.lists += 1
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

describe('a list naming a distro right after a link into it died', () => {
  const platform = process.platform

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    vi.useRealTimers()
  })

  // `wsl -t` takes seconds and WSL lists the distro until it is done; an exec then boots it again.
  // One fake clock for both: the running-list cache outlives a test and answers by probe start.
  it('counts for background work as running only from the confirm window on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
    Object.defineProperty(process, 'platform', { value: 'win32' })
    wsl.listed = ['Terminating']
    noteWslDistroMayHaveStopped('Terminating')
    await vi.advanceTimersByTimeAsync(2_000)

    wsl.lists = 0
    let answer: boolean | undefined
    void isWslDistroRunningForBackgroundWork('Terminating').then((running) => (answer = running))
    await vi.advanceTimersByTimeAsync(0)
    // A list at 2 s still names it: not running yet.
    expect(wsl.lists).toBe(1)
    expect(answer).toBeUndefined()
    // The terminate finishes before the confirm window ends.
    wsl.listed = []
    await vi.advanceTimersByTimeAsync(3_100)
    expect(answer).toBe(false)

    wsl.listed = ['Restarted']
    noteWslDistroMayHaveStopped('Restarted')
    await vi.advanceTimersByTimeAsync(6_000)
    wsl.lists = 0
    const restarted = isWslDistroRunningForBackgroundWork('Restarted')
    await vi.advanceTimersByTimeAsync(0)
    // A list at 6 s naming it: running, from that one list.
    expect(await restarted).toBe(true)
    expect(wsl.lists).toBe(1)
  })
})
