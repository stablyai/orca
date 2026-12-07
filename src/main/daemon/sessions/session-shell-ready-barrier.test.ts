import { describe, expect, it, vi } from 'vitest'
import { SessionShellReadyBarrier } from './session-shell-ready-barrier'
import type { SubprocessHandle } from './session-subprocess-handle'
import { HeadlessEmulator } from '../emulation/headless-emulator'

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
  it('releases a lifecycle PID only after readiness and rejects readiness without an identity', async () => {
    const valid = createBarrier(5000)
    const missing = createBarrier(5000)
    try {
      const ready = valid.barrier.waitForIdentity(new AbortController().signal)
      valid.barrier.ingestSubprocessData('\x1b]777;orca-shell-start:2345\x07')
      expect(valid.barrier.state).toBe('pending')
      valid.barrier.ingestSubprocessData('\x1b]777;orca-shell-ready\x07')
      await expect(ready).resolves.toBe(2345)
      const absent = missing.barrier.waitForIdentity(new AbortController().signal)
      const rejected = expect(absent).rejects.toThrow('worker_lifecycle_shell_identity_unavailable')
      missing.barrier.ingestSubprocessData('\x1b]777;orca-shell-ready\x07')
      await rejected
      expect(missing.writes).toEqual([])
    } finally {
      valid.dispose()
      missing.dispose()
    }
  })

  it('never treats the timeout fallback as lifecycle readiness', async () => {
    vi.useFakeTimers()
    const fixture = createBarrier(50)
    try {
      const waiting = fixture.barrier.waitForIdentity(new AbortController().signal)
      const rejected = expect(waiting).rejects.toThrow(
        'worker_lifecycle_shell_identity_unavailable'
      )
      fixture.barrier.ingestSubprocessData('\x1b]777;orca-shell-start:2345\x07')
      vi.advanceTimersByTime(50)
      await rejected
      expect(fixture.writes).toEqual([])
    } finally {
      fixture.dispose()
      vi.useRealTimers()
    }
  })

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
