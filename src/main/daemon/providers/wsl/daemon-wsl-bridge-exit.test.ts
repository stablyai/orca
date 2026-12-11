import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyWslBridgeExit, type ReadRunningWslDistros } from './daemon-wsl-bridge-exit'
import { WslBridgeBootIdentity } from './daemon-wsl-bridge-boot-identity'
import { runAsWslUserAct } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  noteWslDistroMayHaveStopped,
  noteWslDistroWoken,
  WSL_STOP_CONFIRM_MS,
  WSL_STOP_SETTLE_MS,
  type WslRunningDistrosRead
} from '../../../wsl/discovery/wsl-background-distro-gate'

// The gate's stop and wake notes are module-wide: each test exits its own distro.
let distroId = 0
let distro = ''
const running = (): WslRunningDistrosRead => ({ status: 'confirmed', distros: [distro] })
const STOPPED: WslRunningDistrosRead = { status: 'confirmed', distros: [] }
const UNAVAILABLE: WslRunningDistrosRead = { status: 'unavailable' }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
  distro = `Bridge${++distroId}`
})

afterEach(() => {
  vi.useRealTimers()
})

/** A bridge pane spawned on boot `boot-a` exits; the distro now reports `boot-b`. */
async function exitedPane(shellExit = false) {
  let bootId = 'boot-a'
  const readBootId = vi.fn(async () => bootId)
  const identity = new WslBridgeBootIdentity({
    isRunning: async () => true,
    readBootId,
    noteMayHaveStopped: noteWslDistroMayHaveStopped
  })
  identity.noteSpawn('session-1', distro, 'incarnation-1')
  await vi.waitFor(() => expect(readBootId).toHaveBeenCalledTimes(1))
  bootId = 'boot-b'
  readBootId.mockClear()
  identity.noteExit(distro, {
    cause: shellExit ? { kind: 'exited', exitCode: 1, wslShellReportedExit: true } : undefined
  })
  return { identity, readBootId, exitAt: performance.now() }
}

async function settle<T>(promise: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(WSL_STOP_CONFIRM_MS + 1_000)
  return promise
}

describe('classifyWslBridgeExit', () => {
  it('never execs for a boot id while a terminating distro is still listed', async () => {
    const { identity, readBootId, exitAt } = await exitedPane()
    const readRunning = vi.fn<ReadRunningWslDistros>(async () => running())

    const verdict = await settle(
      classifyWslBridgeExit(distro, exitAt, readRunning, () =>
        identity.rebootedSinceSpawn('session-1', distro)
      )
    )

    expect(verdict).toBe('running')
    expect(readBootId).not.toHaveBeenCalled()
    // Only lists: the one inside the stop's confirm window, and one past it.
    expect(readRunning).toHaveBeenCalledTimes(2)
    expect(readRunning.mock.calls[1][0].startedAfter).toBeGreaterThanOrEqual(
      exitAt + WSL_STOP_CONFIRM_MS
    )
  })

  it('reads the boot id only after a user-initiated respawn woke the distro', async () => {
    const { identity, readBootId, exitAt } = await exitedPane()
    let woken = false
    const bootIdReadsWhileWoken: boolean[] = []
    readBootId.mockImplementation(async () => {
      bootIdReadsWhileWoken.push(woken)
      return 'boot-b'
    })
    const readRunning = vi.fn<ReadRunningWslDistros>(async () => running())

    const classified = classifyWslBridgeExit(distro, exitAt, readRunning, () =>
      identity.rebootedSinceSpawn('session-1', distro)
    )
    // The user opens a WSL terminal in the distro while the first list still names it.
    await vi.advanceTimersByTimeAsync(2_000)
    woken = true
    noteWslDistroWoken(distro, performance.now())

    expect(await settle(classified)).toBe('rebooted')
    expect(bootIdReadsWhileWoken).toEqual([true])
  })

  it('waits out a second exit of the distro noted while it waited on the first', async () => {
    const { exitAt } = await exitedPane()
    const readRunning = vi.fn<ReadRunningWslDistros>(async () => running())
    let verdict: string | undefined
    void classifyWslBridgeExit(distro, exitAt, readRunning, async () => false).then(
      (answer) => (verdict = answer)
    )
    await vi.advanceTimersByTimeAsync(4_000)
    noteWslDistroMayHaveStopped(distro)
    // 5.1 s after the first exit, 1.1 s after the second: still inside the second's window.
    await vi.advanceTimersByTimeAsync(1_100)
    expect(verdict).toBeUndefined()
    readRunning.mockImplementation(async () => STOPPED)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(verdict).toBe('lost')
  })

  it('closes as an ordinary exit once a crash-looping link keeps moving the window on', async () => {
    const { identity, readBootId, exitAt } = await exitedPane()
    const readRunning = vi.fn<ReadRunningWslDistros>(async () => running())
    let verdict: string | undefined
    void classifyWslBridgeExit(distro, exitAt, readRunning, () =>
      identity.rebootedSinceSpawn('session-1', distro)
    ).then((answer) => (verdict = answer))
    // Another pane of the distro exits every 3 s while WSL keeps listing it.
    for (let elapsed = 0; elapsed < 18_000; elapsed += 3_000) {
      await vi.advanceTimersByTimeAsync(3_000)
      noteWslDistroMayHaveStopped(distro)
    }
    expect(verdict).toBe('unavailable')
    expect(readBootId).not.toHaveBeenCalled()
  })

  it('reads no boot id for a user act begun before the exit that settles after it', async () => {
    // A Git or share read of the distro is in flight when `wsl -t` exits the pane.
    let settleAct: () => void = () => {}
    const act = runAsWslUserAct(distro, () => new Promise<void>((resolve) => (settleAct = resolve)))
    const { identity, readBootId, exitAt } = await exitedPane()
    const readRunning = vi.fn<ReadRunningWslDistros>(async () => running())
    const classified = classifyWslBridgeExit(distro, exitAt, readRunning, () =>
      identity.rebootedSinceSpawn('session-1', distro)
    )
    await vi.advanceTimersByTimeAsync(700)
    settleAct()
    await act

    expect(await settle(classified)).toBe('running')
    expect(readBootId).not.toHaveBeenCalled()
  })

  it.each([
    ['lost', STOPPED],
    ['running', null],
    ['unavailable', UNAVAILABLE]
  ] as const)('maps the list past the confirm window to %s', async (expected, later) => {
    const { exitAt } = await exitedPane()
    const rebootedSinceSpawn = vi.fn(async () => true)
    const readRunning = vi.fn<ReadRunningWslDistros>(async () =>
      readRunning.mock.calls.length === 1 ? running() : (later ?? running())
    )

    const verdict = await settle(
      classifyWslBridgeExit(distro, exitAt, readRunning, rebootedSinceSpawn)
    )

    expect(verdict).toBe(expected)
    expect(rebootedSinceSpawn).not.toHaveBeenCalled()
  })

  // `exit 1` in the pane: the guest shell reported it (a terminate kills the shell first).
  it('delivers an exit the guest shell reported on the first list past the settle', async () => {
    const { identity, readBootId, exitAt } = await exitedPane(true)
    const readRunning = vi.fn<ReadRunningWslDistros>(async () => running())
    let verdict: string | undefined
    void classifyWslBridgeExit(distro, exitAt, readRunning, () =>
      identity.rebootedSinceSpawn('session-1', distro)
    ).then((answer) => (verdict = answer))

    await vi.advanceTimersByTimeAsync(WSL_STOP_SETTLE_MS + 1)

    expect(verdict).toBe('running')
    expect(readRunning).toHaveBeenCalledTimes(1)
    expect(readBootId).not.toHaveBeenCalled()
  })

  it('still waits out the confirm window for an exit no shell reported', async () => {
    const { exitAt } = await exitedPane(false)
    const readRunning = vi.fn<ReadRunningWslDistros>(async () =>
      readRunning.mock.calls.length === 1 ? running() : STOPPED
    )
    let verdict: string | undefined
    void classifyWslBridgeExit(distro, exitAt, readRunning, async () => false).then(
      (answer) => (verdict = answer)
    )

    await vi.advanceTimersByTimeAsync(WSL_STOP_SETTLE_MS + 1)
    expect(verdict).toBeUndefined()
    await vi.advanceTimersByTimeAsync(WSL_STOP_CONFIRM_MS)
    expect(verdict).toBe('lost')
  })
})
