import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyWslPaneExit, type ReadRunningWslDistros } from './daemon-wsl-pane-exit'
import { WslPaneBootIdentity } from './daemon-wsl-pane-boot-identity'
import { runAsWslUserAct } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  noteWslDistroMayHaveStopped,
  WSL_STOP_CONFIRM_MS,
  type WslRunningDistrosRead
} from '../../../wsl/discovery/wsl-background-distro-gate'

// The gate's stop and wake notes are module-wide: each test exits its own distro.
let distroId = 0
let distro = ''
const running = (): WslRunningDistrosRead => ({ status: 'confirmed', distros: [distro] })
const STOPPED: WslRunningDistrosRead = { status: 'confirmed', distros: [] }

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
  const identity = new WslPaneBootIdentity({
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

describe('WslPaneBootIdentity', () => {
  it('retries a failed spawn boot ID read for a later pane', async () => {
    let isRunning = false
    let bootId = 'boot-a'
    const readBootId = vi.fn(async () => bootId)
    const identity = new WslPaneBootIdentity({
      isRunning: async () => isRunning,
      readBootId
    })

    identity.noteSpawn('session-1', distro)
    expect(await identity.rebootedSinceSpawn('session-1', distro)).toBe(false)
    expect(readBootId).not.toHaveBeenCalled()

    isRunning = true
    identity.noteSpawn('session-2', distro)
    await vi.waitFor(() => expect(readBootId).toHaveBeenCalledTimes(1))
    identity.noteSpawn('session-3', distro)

    bootId = 'boot-b'
    expect(
      await Promise.all([
        identity.rebootedSinceSpawn('session-2', distro),
        identity.rebootedSinceSpawn('session-3', distro)
      ])
    ).toEqual([true, true])
    expect(readBootId).toHaveBeenCalledTimes(2)
  })
})

describe('classifyWslPaneExit', () => {
  it('never execs for a boot id while a terminating distro is still listed', async () => {
    const { identity, readBootId, exitAt } = await exitedPane()
    const readRunning = vi.fn<ReadRunningWslDistros>(async () => running())

    const verdict = await settle(
      classifyWslPaneExit(distro, exitAt, readRunning, () =>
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

  it('waits out a second exit of the distro noted while it waited on the first', async () => {
    const { exitAt } = await exitedPane()
    const readRunning = vi.fn<ReadRunningWslDistros>(async () => running())
    let verdict: string | undefined
    void classifyWslPaneExit(distro, exitAt, readRunning, async () => false).then(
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

  it('reads no boot id for a user act begun before the exit that settles after it', async () => {
    // A Git or share read of the distro is in flight when `wsl -t` exits the pane.
    let settleAct: () => void = () => {}
    const act = runAsWslUserAct(distro, () => new Promise<void>((resolve) => (settleAct = resolve)))
    const { identity, readBootId, exitAt } = await exitedPane()
    const readRunning = vi.fn<ReadRunningWslDistros>(async () => running())
    const classified = classifyWslPaneExit(distro, exitAt, readRunning, () =>
      identity.rebootedSinceSpawn('session-1', distro)
    )
    await vi.advanceTimersByTimeAsync(700)
    settleAct()
    await act

    expect(await settle(classified)).toBe('running')
    expect(readBootId).not.toHaveBeenCalled()
  })
})
