import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalSessionTeardown } from '../terminal-session-teardown'
import { disposeTerminalHostSessions } from '../terminal-host-disposal'
import { TerminalHostTombstones } from '../terminal-host-tombstones'
import type { Session } from '../../sessions/session'
import type { DescendantSnapshot } from '../../../pty/process-retirement/pty-descendant-termination'
import { ROOT_SHELL_HANGUP_GRACE_MS } from '../../sessions/immediate-kill-reply-budget'

const killWithDescendantSweepMock = vi.hoisted(() => vi.fn())
const terminateShutdownDescendantsMock = vi.hoisted(() => vi.fn())
const signalPosixPtyProcessGroupsMock = vi.hoisted(() => vi.fn())
vi.mock('../../../pty/process-retirement/posix-pty-process-groups', () => ({
  signalPosixPtyProcessGroups: signalPosixPtyProcessGroupsMock
}))
vi.mock('../../sessions/terminal-descendant-shutdown', () => ({
  terminateShutdownDescendants: terminateShutdownDescendantsMock
}))
vi.mock('../../../pty/process-retirement/pty-descendant-termination', () => ({
  killWithDescendantSweep: killWithDescendantSweepMock
}))

function createPlainShellSession(overrides: Partial<Session> = {}): Session {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: teardown reads only these session members.
  return {
    launchAgent: undefined,
    pid: 4242,
    isAlive: true,
    forceKillAndWaitForExit: vi.fn(async () => {}),
    physicalCompletion: Promise.resolve(),
    beginTermination: vi.fn(() => true),
    terminateOwnedTree: vi.fn<Session['terminateOwnedTree']>(() => 'terminated'),
    ...overrides
  } as unknown as Session
}

describe('TerminalSessionTeardown plain-shell teardown', () => {
  let platformDescriptor: PropertyDescriptor | undefined

  beforeEach(() => {
    platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    killWithDescendantSweepMock.mockReset()
    killWithDescendantSweepMock.mockResolvedValue(undefined)
    terminateShutdownDescendantsMock.mockReset()
    terminateShutdownDescendantsMock.mockResolvedValue('exited')
    signalPosixPtyProcessGroupsMock.mockReset()
    signalPosixPtyProcessGroupsMock.mockResolvedValue(undefined)
  })

  afterEach(() => {
    if (platformDescriptor) {
      Object.defineProperty(process, 'platform', platformDescriptor)
    }
  })

  function sweepWithoutDescendants(): void {
    killWithDescendantSweepMock.mockImplementationOnce(async (_pid, _killRoot, deps) => {
      await deps.terminateDescendants({
        root: { pid: 4242, startedAt: 'root' },
        rootPgid: 4242,
        descendants: [],
        capturedAtMs: 1_000
      })
    })
  }

  it('kills detached groups and hangs up the root before force-killing it on an explicit close', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const order: string[] = []
    const session = createPlainShellSession({
      shellIsRootChild: false,
      forceKillAndWaitForExit: vi.fn(async () => {
        order.push('force-kill')
      })
    })
    signalPosixPtyProcessGroupsMock.mockImplementationOnce(async (pid, signal, _fallback, deps) => {
      order.push(`groups:${pid}:${signal}:${deps.rootSignal}`)
    })
    sweepWithoutDescendants()
    const teardown = new TerminalSessionTeardown(new Map([['s1', session]]))
    await teardown.kill('s1', { immediate: true }, new TerminalHostTombstones(8))
    expect(order).toEqual(['groups:4242:SIGKILL:SIGHUP', 'force-kill'])
  })

  it('hangs up only the root when the group sweep falls back', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const session = createPlainShellSession({ shellIsRootChild: false, signal: vi.fn() })
    signalPosixPtyProcessGroupsMock.mockImplementationOnce(async (_pid, _signal, fallback) => {
      fallback()
    })
    sweepWithoutDescendants()
    const teardown = new TerminalSessionTeardown(new Map([['s1', session]]))
    await teardown.kill('s1', { immediate: true }, new TerminalHostTombstones(8))
    expect(session.signal).toHaveBeenCalledExactlyOnceWith('SIGHUP')
    expect(session.forceKillAndWaitForExit).toHaveBeenCalledOnce()
  })

  it.each([
    ['live', false],
    ['unverifiable', false],
    ['exited', true]
  ] as const)(
    'skips the hang-up when the descendant verdict is %s and shellIsRootChild is %s',
    async (verdict, shellIsRootChild) => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
      terminateShutdownDescendantsMock.mockResolvedValue(verdict)
      const session = createPlainShellSession({ shellIsRootChild })
      sweepWithoutDescendants()
      const teardown = new TerminalSessionTeardown(new Map([['s1', session]]))
      await teardown.kill('s1', { immediate: true }, new TerminalHostTombstones(8))
      expect(signalPosixPtyProcessGroupsMock).not.toHaveBeenCalled()
      expect(session.forceKillAndWaitForExit).toHaveBeenCalledOnce()
    }
  )

  it('force-kills a root that ignores the hang-up once the grace ends', async () => {
    vi.useFakeTimers()
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
      const session = createPlainShellSession({
        shellIsRootChild: false,
        physicalCompletion: new Promise<void>(() => {})
      })
      sweepWithoutDescendants()
      const teardown = new TerminalSessionTeardown(new Map([['s1', session]]))
      const closing = teardown.kill('s1', { immediate: true }, new TerminalHostTombstones(8))
      await vi.advanceTimersByTimeAsync(ROOT_SHELL_HANGUP_GRACE_MS - 1)
      expect(session.forceKillAndWaitForExit).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await closing
      expect(session.forceKillAndWaitForExit).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases a guarded teardown when its existing ancestry scan finds detached work', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const session = createPlainShellSession({ cancelTermination: vi.fn() })
    const teardown = new TerminalSessionTeardown(new Map([['s1', session]]))
    const snapshot: DescendantSnapshot = {
      root: { pid: 4242, startedAt: 'root' },
      rootPgid: 4242,
      descendants: [{ pid: 4243, ppid: 4242, pgid: 4243, startedAt: 'worker' }],
      capturedAtMs: 1_000
    }
    killWithDescendantSweepMock.mockImplementationOnce(
      async (
        _pid: number,
        _killRoot: () => void,
        deps: { verifySnapshot?: (value: DescendantSnapshot) => void }
      ) => deps.verifySnapshot?.(snapshot)
    )
    const guarded = teardown.killSession('s1', session, true, {
      shellPids: new Set([4242]),
      verifyIdle: () => {}
    })
    await expect(guarded).rejects.toMatchObject({ reason: 'running_work' })
    expect(session.cancelTermination).toHaveBeenCalledOnce()
    expect(session.forceKillAndWaitForExit).not.toHaveBeenCalled()
  })

  it('keeps owning the shell and its detached work when shutdown joins a guarded teardown', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const capture = Promise.withResolvers<DescendantSnapshot>()
    const session = createPlainShellSession({
      cancelTermination: vi.fn(),
      detachAllClients: vi.fn()
    })
    const sessions = new Map([['s1', session]])
    const teardown = new TerminalSessionTeardown(sessions)
    const detachedWork = {
      root: { pid: 4242, startedAt: 'root' },
      rootPgid: 4242,
      descendants: [{ pid: 4243, ppid: 4242, pgid: 4243, startedAt: 'worker' }],
      capturedAtMs: 1_000
    }
    const stopWorker = vi.fn()
    killWithDescendantSweepMock
      .mockImplementationOnce(async (_pid, _killRoot, deps) => {
        deps.verifySnapshot(await capture.promise)
      })
      .mockImplementationOnce(async (_pid, _killRoot, deps) => {
        if (deps.ownsRoot()) {
          deps.terminateDescendants(detachedWork)
          stopWorker()
        }
      })
    const guarded = teardown.killSession('s1', session, true, {
      shellPids: new Set([4242]),
      verifyIdle: () => {}
    })
    const disposing = disposeTerminalHostSessions({
      sessions,
      sessionTeardown: teardown,
      pendingCreations: new Map(),
      killedTombstones: { clear: vi.fn() }
    })
    await Promise.resolve()
    await Promise.resolve()
    capture.resolve(detachedWork)
    await Promise.all([guarded, disposing])
    expect(stopWorker).toHaveBeenCalledOnce()
    expect(sessions.size).toBe(0)
  })
  it('ends the terminal the plain way when a tab close joins a guarded teardown that then refuses', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const capture = Promise.withResolvers<DescendantSnapshot>()
    const session = createPlainShellSession({
      cancelTermination: vi.fn(),
      signalTerminationRoot: vi.fn(),
      scheduleForceDisposeFallback: vi.fn()
    })
    const teardown = new TerminalSessionTeardown(new Map([['s1', session]]))
    const tombstones = new TerminalHostTombstones(8)
    killWithDescendantSweepMock
      .mockImplementationOnce(async (_pid, _killRoot, deps) => {
        deps.verifySnapshot(await capture.promise)
      })
      .mockImplementationOnce(async (_pid, killRoot: () => void) => killRoot())
    const guarded = teardown.kill(
      's1',
      { immediate: true, idleGuard: { shellPids: new Set([4242]), verifyIdle: () => {} } },
      tombstones
    )
    const closing = teardown.kill('s1', { immediate: false }, tombstones)
    capture.resolve({
      root: { pid: 4242, startedAt: 'root' },
      rootPgid: 4242,
      descendants: [{ pid: 4243, ppid: 4242, pgid: 4243, startedAt: 'worker' }],
      capturedAtMs: 1_000
    })
    await Promise.all([guarded.catch(() => {}), closing])
    // A plain close signals the shell's root; it never force-kills like an explicit immediate end.
    expect(session.signalTerminationRoot).toHaveBeenCalledOnce()
    expect(session.forceKillAndWaitForExit).not.toHaveBeenCalled()
    expect(tombstones.has('s1')).toBe(true)
  })
})
