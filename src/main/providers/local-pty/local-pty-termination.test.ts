import type * as pty from 'node-pty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ROOT_SHELL_HANGUP_GRACE_MS } from '../../daemon/sessions/immediate-kill-reply-budget'
import {
  clearPtyState,
  ptyAgentSessionIds,
  ptyPhysicalExits,
  ptyProcesses,
  ptyReportsChildExitStatus
} from './local-pty-provider-state'
import { createPtyPhysicalExit, shutdownLocalPty } from './local-pty-termination'

const killWithDescendantSweepMock = vi.hoisted(() => vi.fn())
const terminateShutdownDescendantsMock = vi.hoisted(() => vi.fn())
const signalPosixPtyProcessGroupsMock = vi.hoisted(() => vi.fn())
const forceKillPosixPtyProcessGroupsMock = vi.hoisted(() => vi.fn())
vi.mock('../../pty/process-retirement/pty-descendant-termination', () => ({
  killWithDescendantSweep: killWithDescendantSweepMock
}))
vi.mock('../../daemon/sessions/terminal-descendant-shutdown', () => ({
  terminateShutdownDescendants: terminateShutdownDescendantsMock
}))
vi.mock('../../pty/process-retirement/posix-pty-process-groups', () => ({
  signalPosixPtyProcessGroups: signalPosixPtyProcessGroupsMock,
  forceKillPosixPtyProcessGroups: forceKillPosixPtyProcessGroupsMock,
  forceKillPosixPtyProcessGroupsSync: vi.fn()
}))
vi.mock('../../windows/windows-pty-job', () => ({ terminatePtyJob: vi.fn() }))

const PTY_ID = 'local-1'

function trackPlainShell(): pty.IPty {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: termination reads only pid and kill.
  const proc = { pid: 4242, kill: vi.fn() } as unknown as pty.IPty
  ptyProcesses.set(PTY_ID, proc)
  ptyReportsChildExitStatus.set(PTY_ID, true)
  createPtyPhysicalExit(PTY_ID)
  return proc
}

function exitRoot(): void {
  ptyPhysicalExits.get(PTY_ID)?.markExited()
  clearPtyState(PTY_ID)
}

describe('local PTY immediate close', () => {
  let platformDescriptor: PropertyDescriptor | undefined
  let order: string[]

  beforeEach(() => {
    platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    order = []
    killWithDescendantSweepMock.mockReset()
    killWithDescendantSweepMock.mockImplementation(async (_pid, killRoot, deps) => {
      await deps.terminateDescendants({
        root: { pid: 4242, startedAt: 'root' },
        rootPgid: 4242,
        descendants: [],
        capturedAtMs: 1_000
      })
      killRoot()
    })
    terminateShutdownDescendantsMock.mockReset()
    terminateShutdownDescendantsMock.mockResolvedValue('exited')
    signalPosixPtyProcessGroupsMock.mockReset()
    signalPosixPtyProcessGroupsMock.mockImplementation(async (pid, signal, _fallback, deps) => {
      order.push(`groups:${pid}:${signal}:${deps.rootSignal}`)
    })
    forceKillPosixPtyProcessGroupsMock.mockReset()
    forceKillPosixPtyProcessGroupsMock.mockImplementation(async (_pid, _fallback, deps) => {
      order.push(`force-kill:owned=${deps.ownsRoot()}`)
      exitRoot()
    })
  })

  afterEach(() => {
    clearPtyState(PTY_ID)
    if (platformDescriptor) {
      Object.defineProperty(process, 'platform', platformDescriptor)
    }
  })

  it('hangs up a plain root shell and skips the force-kill sweep once it exits', async () => {
    trackPlainShell()
    signalPosixPtyProcessGroupsMock.mockImplementationOnce(async (pid, signal, _fallback, deps) => {
      order.push(`groups:${pid}:${signal}:${deps.rootSignal}`)
      exitRoot()
    })
    await shutdownLocalPty(PTY_ID, { immediate: true })
    expect(order).toEqual(['groups:4242:SIGKILL:SIGHUP'])
  })

  it('hangs up only the root when the group sweep falls back', async () => {
    const proc = trackPlainShell()
    signalPosixPtyProcessGroupsMock.mockImplementationOnce(async (_pid, _signal, fallback) => {
      fallback()
      exitRoot()
    })
    await shutdownLocalPty(PTY_ID, { immediate: true })
    expect(proc.kill).toHaveBeenCalledExactlyOnceWith('SIGHUP')
  })

  it('force-kills a root that ignores the hang-up once the grace ends', async () => {
    vi.useFakeTimers()
    try {
      trackPlainShell()
      const closing = shutdownLocalPty(PTY_ID, { immediate: true })
      await vi.advanceTimersByTimeAsync(ROOT_SHELL_HANGUP_GRACE_MS - 1)
      expect(order).toEqual(['groups:4242:SIGKILL:SIGHUP'])
      await vi.advanceTimersByTimeAsync(1)
      await closing
      expect(order).toEqual(['groups:4242:SIGKILL:SIGHUP', 'force-kill:owned=true'])
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['an agent', true, true, 'exited'],
    ['a login-wrapped shell', false, false, 'exited'],
    ['a root with live descendants', false, true, 'live'],
    ['a root with unverifiable descendants', false, true, 'unverifiable']
  ] as const)(
    'force-kills %s without a hang-up',
    async (_label, isAgent, reportsChildExitStatus, verdict) => {
      trackPlainShell()
      ptyReportsChildExitStatus.set(PTY_ID, reportsChildExitStatus)
      if (isAgent) {
        ptyAgentSessionIds.add(PTY_ID)
      }
      terminateShutdownDescendantsMock.mockResolvedValue(verdict)
      await shutdownLocalPty(PTY_ID, { immediate: true })
      expect(order).toEqual(['force-kill:owned=true'])
    }
  )
})
