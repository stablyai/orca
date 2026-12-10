import { afterEach, describe, expect, it, vi } from 'vitest'

const trackMock = vi.fn()

vi.mock('../../telemetry/rust-native-daemon-telemetry', () => ({
  trackRustNativeDaemonLaunch: (...args: unknown[]) => trackMock(...args)
}))

import {
  observeDaemonRustPtyHostLaunch,
  resetObservedDaemonRustPtyHostLaunchesForTest
} from './daemon-rust-pty-host-telemetry-event'

describe('observeDaemonRustPtyHostLaunch', () => {
  afterEach(() => {
    trackMock.mockReset()
    resetObservedDaemonRustPtyHostLaunchesForTest()
  })

  it('deduplicates by launchNonce and attemptId, retries pre-init drops, and ignores malformed payloads', () => {
    const idA = { pid: 100, startedAtMs: 1, launchNonce: 'nonce-a' }
    const idB = { pid: 200, startedAtMs: 2, launchNonce: 'nonce-b' }

    // Pre-init drop (track returns false) is not cached, so a subsequent spawn reports it.
    trackMock.mockReturnValueOnce(false)
    observeDaemonRustPtyHostLaunch(idA, { attemptId: 1, outcome: 'launched', reason: 'ok' })
    expect(trackMock).toHaveBeenCalledTimes(1)

    trackMock.mockReturnValue(true)
    observeDaemonRustPtyHostLaunch(idA, { attemptId: 1, outcome: 'launched', reason: 'ok' })
    // Duplicate attemptId for the same incarnation is suppressed.
    observeDaemonRustPtyHostLaunch(idA, { attemptId: 1, outcome: 'launched', reason: 'ok' })
    expect(trackMock).toHaveBeenCalledTimes(2)
    expect(trackMock).toHaveBeenLastCalledWith({
      daemon: 'terminal_host',
      outcome: 'launched',
      reason: 'ok'
    })

    // A newer attemptId on the same incarnation or a fresh incarnation reports again.
    observeDaemonRustPtyHostLaunch(idA, {
      attemptId: 2,
      outcome: 'fallback_node',
      reason: 'spawn_error'
    })
    observeDaemonRustPtyHostLaunch(idB, { attemptId: 1, outcome: 'launched', reason: 'ok' })
    expect(trackMock).toHaveBeenCalledTimes(4)

    // Older daemons (undefined) or malformed payloads are ignored without throwing.
    observeDaemonRustPtyHostLaunch(idA, undefined)
    observeDaemonRustPtyHostLaunch(idA, { attemptId: 3, outcome: 'launched', reason: 'bogus' })
    observeDaemonRustPtyHostLaunch(null, { attemptId: 3, outcome: 'launched', reason: 'ok' })
    expect(trackMock).toHaveBeenCalledTimes(4)
  })
})
