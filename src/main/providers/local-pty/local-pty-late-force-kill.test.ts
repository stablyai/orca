import type { IPty } from 'node-pty'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearPtyState, ptyPhysicalExits, ptyProcesses } from './local-pty-provider-state'
import {
  createPtyPhysicalExit,
  LOCAL_PTY_GRACEFUL_FORCE_TIMEOUT_MS,
  shutdownLocalPty
} from './local-pty-termination'

const sweep = vi.hoisted(() => ({ fail: (_error: Error): void => {} }))
vi.mock('../../pty/process-retirement/posix-pty-process-groups', () => ({
  forceKillPosixPtyProcessGroups: () =>
    new Promise<void>((_resolve, reject) => {
      sweep.fail = reject
    }),
  forceKillPosixPtyProcessGroupsSync: () => {}
}))

const ID = 'reused-id'

function start(pid: number): string[] {
  const signals: string[] = []
  createPtyPhysicalExit(ID)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a graceful shutdown only reads the pid and signals.
  ptyProcesses.set(ID, { pid, kill: (signal: string) => signals.push(signal) } as unknown as IPty)
  return signals
}

function exit(): void {
  ptyPhysicalExits.get(ID)?.markExited()
  clearPtyState(ID)
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  exit()
  vi.useRealTimers()
})

// Windows has no graceful phase.
it.skipIf(process.platform === 'win32')(
  'still stops the next PTY of an id whose last force-kill failed after the exit',
  async () => {
    start(4001)
    const firstStop = shutdownLocalPty(ID, {})
    await vi.advanceTimersByTimeAsync(LOCAL_PTY_GRACEFUL_FORCE_TIMEOUT_MS)
    exit()
    await firstStop
    sweep.fail(new Error('EPERM'))
    await vi.advanceTimersByTimeAsync(0)

    const signals = start(4002)
    const secondStop = shutdownLocalPty(ID, {})
    await vi.advanceTimersByTimeAsync(0)
    expect(signals).toEqual(['SIGTERM'])
    exit()
    await secondStop
  }
)
