import { afterEach, describe, expect, it, vi } from 'vitest'
import { Session } from './session'
import { SessionShellReadyBarrier } from './session-shell-ready-barrier'
import type { SubprocessHandle } from './session-subprocess-handle'
import { HeadlessEmulator } from '../emulation/headless-emulator'
import {
  STARTUP_COMMAND_HOLD_MAX_MS,
  type ShellForegroundOwnership,
  type ShellForegroundProbe
} from '../../pty/shell-startup/shell-startup-timeout-gate'

function createBarrier(shellReadyTimeoutMs = 50) {
  const writes: string[] = []
  const emulator = new HeadlessEmulator({ cols: 80, rows: 24 })
  const subprocess: SubprocessHandle = {
    pid: 1234,
    shellPath: '/bin/zsh',
    getForegroundProcess: () => null,
    write: (data: string) => {
      writes.push(data)
    },
    resize: () => {},
    kill: () => {},
    forceKill: () => {},
    terminateOwnedTree: () => 'unavailable',
    signal: () => {},
    onData: () => {},
    onExit: () => {},
    dispose: () => {}
  }

  const barrier = new SessionShellReadyBarrier({
    sessionId: 'sess-1',
    subprocess,
    responderParser: emulator.responderParser,
    shellReadySupported: true,
    shellReadyTimeoutMs,
    installDeviceAttributesFilter: () => {},
    releaseDeviceAttributesFilter: () => {},
    acceptStartupIngress: () => {}
  })

  return {
    barrier,
    writes,
    dispose: () => {
      barrier.dispose()
      emulator.dispose()
    }
  }
}

describe('SessionShellReadyBarrier typeahead clear invariants', () => {
  it('never sends Ctrl-U on shell-ready timeout when an rc-file reader may own stdin', () => {
    vi.useFakeTimers()
    const { barrier, writes, dispose } = createBarrier(50)
    try {
      expect(barrier.tryEnqueue('claude\n')).toBe(true)
      barrier.observeTypedInput('passphrase')
      vi.advanceTimersByTime(50)
      expect(barrier.state).toBe('timed_out')
      expect(writes).toEqual(['claude\n'])
    } finally {
      dispose()
      vi.useRealTimers()
    }
  })

  it('clears unsubmitted typeahead on ready, but not after a submitted line (e.g. answered rc question)', () => {
    vi.useFakeTimers()
    const readyMarker = '\x1b]777;orca-shell-ready\x07'

    // Answered rc-file prompt ("y" + Enter): no Ctrl-U when shell reaches ready.
    const answered = createBarrier(5_000)
    try {
      expect(answered.barrier.tryEnqueue('claude\n')).toBe(true)
      answered.barrier.observeTypedInput('y')
      answered.barrier.observeTypedInput('\r')
      answered.barrier.ingestSubprocessData(readyMarker)
      vi.advanceTimersByTime(250)
      expect(answered.barrier.state).toBe('ready')
      expect(answered.writes).toEqual(['claude\n'])
    } finally {
      answered.dispose()
    }

    // Unsubmitted typeahead ("hello"): kills typed line before injecting startup command.
    const unsubmitted = createBarrier(5_000)
    try {
      expect(unsubmitted.barrier.tryEnqueue('claude\n')).toBe(true)
      unsubmitted.barrier.observeTypedInput('y\rhello')
      unsubmitted.barrier.ingestSubprocessData(readyMarker)
      vi.advanceTimersByTime(250)
      expect(unsubmitted.barrier.state).toBe('ready')
      expect(unsubmitted.writes).toEqual([' \x15', 'claude\n'])
    } finally {
      unsubmitted.dispose()
      vi.useRealTimers()
    }
  })
})

function createSessionHarness(options: { probe: ShellForegroundProbe; timeoutMs?: number }) {
  const writes: string[] = []
  const events: { event: string; details: Record<string, unknown> }[] = []
  let dataListener: ((data: string) => void) | null = null
  let exitListener: ((code: number) => void) | null = null

  const subprocess: SubprocessHandle = {
    pid: 4242,
    shellPath: '/bin/zsh',
    slavePath: '/dev/ttys042',
    getForegroundProcess: () => null,
    write: (data: string) => {
      writes.push(data)
    },
    resize: () => {},
    kill: () => {},
    forceKill: () => {},
    terminateOwnedTree: () => 'unavailable',
    signal: () => {},
    onData: (cb) => {
      dataListener = cb
    },
    onExit: (cb) => {
      exitListener = cb
    },
    dispose: () => {}
  }

  const session = new Session({
    sessionId: 'sess-gate',
    cols: 80,
    rows: 24,
    subprocess,
    shellReadySupported: true,
    shellReadyTimeoutMs: options.timeoutMs ?? 15_000,
    probeShellForeground: options.probe,
    reportReadinessEvent: (event, details) => {
      events.push({ event, details })
    }
  })

  return {
    session,
    writes,
    events,
    emitData: (data: string) => dataListener?.(data),
    emitExit: (code = 0) => exitListener?.(code)
  }
}

describe('Session startup-command foreground gate on shell-ready timeout', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds the startup command while a login prompt owns the foreground, drops it at expiry, and never logs command text', async () => {
    vi.useFakeTimers()
    const harness = createSessionHarness({
      probe: async () => ({
        owned: false,
        foreground: 'login',
        reason: 'non_shell_foreground'
      })
    })
    try {
      harness.session.writeStartupCommand('echo SECRET_TOKEN_123\r')

      await vi.advanceTimersByTimeAsync(15_000)
      expect(harness.writes).toEqual([])
      expect(harness.session.shellState).toBe('pending')

      await vi.advanceTimersByTimeAsync(STARTUP_COMMAND_HOLD_MAX_MS)
      expect(harness.writes).toEqual([])
      expect(harness.session.shellState).toBe('timed_out')
      expect(harness.session.startupInputQueued()).toBe(false)
      expect(harness.events.some((e) => e.event === 'startup-command-held-expired')).toBe(true)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(harness.writes).toEqual([])
      const heldEvents = harness.events.filter((e) => e.event === 'startup-command-held')
      expect(heldEvents).toHaveLength(1)
      expect(heldEvents[0]?.details).toMatchObject({
        foreground: 'login',
        reason: 'non_shell_foreground'
      })
      expect(JSON.stringify(harness.events)).not.toContain('SECRET_TOKEN_123')
    } finally {
      harness.session.dispose()
    }
  })

  it('holds during an rc-file read and sends once the shell takes the foreground, clearing typed-ahead text', async () => {
    vi.useFakeTimers()
    let ownership: ShellForegroundOwnership = {
      owned: false,
      foreground: 'zsh',
      reason: 'canonical_input'
    }
    const harness = createSessionHarness({ probe: async () => ownership })
    try {
      harness.session.writeStartupCommand('claude\r')

      await vi.advanceTimersByTimeAsync(15_000)
      expect(harness.writes).toEqual([])
      expect(harness.events.filter((e) => e.event === 'startup-command-held')).toHaveLength(1)

      // Human input still passes through to the rc-file read prompt.
      harness.session.write('y\r')
      expect(harness.writes).toEqual(['y\r'])
      harness.session.write('echo ')

      // A proven shell prompt clears the unsubmitted typed text before the command.
      ownership = { owned: true, atShellPrompt: true }
      await vi.advanceTimersByTimeAsync(2_000)
      expect(harness.writes).toEqual(['y\r', 'echo ', ' \x15', 'claude\r'])
      expect(harness.session.shellState).toBe('timed_out')
    } finally {
      harness.session.dispose()
    }
  })

  it('sends at 15 s when no marker arrived but the shell owns the foreground', async () => {
    vi.useFakeTimers()
    const harness = createSessionHarness({ probe: async () => ({ owned: true }) })
    try {
      harness.session.writeStartupCommand('claude\r')

      await vi.advanceTimersByTimeAsync(15_000)
      expect(harness.writes).toEqual(['claude\r'])
      expect(harness.session.shellState).toBe('timed_out')
      expect(harness.events.some((e) => e.event === 'startup-command-held')).toBe(false)
      expect(harness.events.some((e) => e.event === 'shell-ready-timeout')).toBe(true)
    } finally {
      harness.session.dispose()
    }
  })

  it('sends once when a late ready marker arrives while held', async () => {
    vi.useFakeTimers()
    let ownership: ShellForegroundOwnership = {
      owned: false,
      foreground: 'sleep',
      reason: 'non_shell_foreground'
    }
    const harness = createSessionHarness({ probe: async () => ownership })
    try {
      harness.session.writeStartupCommand('claude\r')

      await vi.advanceTimersByTimeAsync(15_000)
      expect(harness.writes).toEqual([])

      harness.emitData('\x1b]777;orca-shell-ready\x07')
      expect(harness.writes).toEqual(['claude\r'])
      expect(harness.session.shellState).toBe('ready')

      ownership = { owned: true }
      await vi.advanceTimersByTimeAsync(10_000)
      expect(harness.writes).toEqual(['claude\r'])
    } finally {
      harness.session.dispose()
    }
  })

  it('drops the held command and leaves no polling timers when the session exits', async () => {
    vi.useFakeTimers()
    let probeCalls = 0
    let ownership: ShellForegroundOwnership = {
      owned: false,
      foreground: 'login',
      reason: 'non_shell_foreground'
    }
    const harness = createSessionHarness({
      probe: async () => {
        probeCalls += 1
        return ownership
      }
    })
    try {
      harness.session.writeStartupCommand('claude\r')

      await vi.advanceTimersByTimeAsync(15_000)
      expect(harness.writes).toEqual([])
      expect(probeCalls).toBeGreaterThan(0)

      harness.emitExit(0)
      expect(harness.session.startupInputQueued()).toBe(false)
      const callsAtExit = probeCalls
      ownership = { owned: true }
      await vi.advanceTimersByTimeAsync(60_000)

      expect(harness.writes).toEqual([])
      expect(probeCalls).toBe(callsAtExit)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      harness.session.dispose()
    }
  })
})
