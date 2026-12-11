import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonBridgeSessionVerdict } from './wsl-bridge-daemon-sessions'
import { WslRelayIdleStop } from './wsl-hook-relay-idle-stop'
import type { WslRelayDistroState } from './wsl-hook-relay-state'
import { wslHookRelayStateKey } from './wsl-hook-relay-state-key'

function runningState(distro = 'Ubuntu'): WslRelayDistroState {
  return {
    distro,
    phase: 'running',
    launchKinds: new Set(),
    failures: 0,
    cooldownUntil: 0
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('WslRelayIdleStop lifecycle', () => {
  it('does not re-arm a timer when disposed during an in-flight daemon check', async () => {
    vi.useFakeTimers()
    const state = runningState('Ubuntu')
    const states = new Map<string, WslRelayDistroState>([
      [wslHookRelayStateKey(state.distro), state]
    ])
    let disposed = false
    let resolveVerdict: ((verdict: DaemonBridgeSessionVerdict) => void) | undefined
    const daemonBridgeSessions = vi.fn(
      () =>
        new Promise<DaemonBridgeSessionVerdict>((resolve) => {
          resolveVerdict = resolve
        })
    )
    const idle = new WslRelayIdleStop({
      idleMs: 1_000,
      states,
      livePtyCount: () => 0,
      daemonBridgeSessions,
      isDisposed: () => disposed,
      clearRecoveryTimers: () => {},
      warn: () => {}
    })

    idle.update(state)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(daemonBridgeSessions).toHaveBeenCalledTimes(1)

    disposed = true
    idle.dispose(true)
    states.clear()
    resolveVerdict?.('present')
    await Promise.resolve()

    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(daemonBridgeSessions).toHaveBeenCalledTimes(1)
  })

  it('does not re-arm a timer when state is removed during non-permanent dispose', async () => {
    vi.useFakeTimers()
    const state = runningState('Ubuntu')
    const states = new Map<string, WslRelayDistroState>([
      [wslHookRelayStateKey(state.distro), state]
    ])
    let resolveVerdict: ((verdict: DaemonBridgeSessionVerdict) => void) | undefined
    const daemonBridgeSessions = vi.fn(
      () =>
        new Promise<DaemonBridgeSessionVerdict>((resolve) => {
          resolveVerdict = resolve
        })
    )
    const idle = new WslRelayIdleStop({
      idleMs: 1_000,
      states,
      livePtyCount: () => 0,
      daemonBridgeSessions,
      isDisposed: () => false,
      clearRecoveryTimers: () => {},
      warn: () => {}
    })

    idle.update(state)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(daemonBridgeSessions).toHaveBeenCalledTimes(1)

    // Non-permanent dispose (hooks toggled off) clears states without flipping isDisposed.
    idle.dispose(false)
    states.clear()
    resolveVerdict?.('unknown')
    await Promise.resolve()

    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(daemonBridgeSessions).toHaveBeenCalledTimes(1)
  })

  it('does not arm a timer when update() is called for a superseded state', () => {
    vi.useFakeTimers()
    const stale = runningState('Ubuntu')
    const current = runningState('Ubuntu')
    const states = new Map<string, WslRelayDistroState>([
      [wslHookRelayStateKey(current.distro), current]
    ])
    const idle = new WslRelayIdleStop({
      idleMs: 1_000,
      states,
      livePtyCount: () => 0,
      daemonBridgeSessions: async () => 'none',
      isDisposed: () => false,
      clearRecoveryTimers: () => {},
      warn: () => {}
    })

    idle.update(stale)
    expect(vi.getTimerCount()).toBe(0)
  })
})
