import { afterEach, describe, expect, it, vi } from 'vitest'

const trackMock = vi.fn()

vi.mock('../../telemetry/rust-native-daemon-telemetry', () => ({
  trackRustNativeDaemonLaunch: (...args: unknown[]) => trackMock(...args)
}))

import { classifyRustPtyHostLaunchError } from '../../pty/rust-pty-host/rust-pty-launch-status'
import { classifyHandoverFailureDetail } from '../launch/daemon-live-handover-gate'
import { DaemonConnectionLostError } from '../protocol/daemon-errors'
import {
  observeDaemonRustPtyHostLaunch,
  resetObservedDaemonRustPtyHostLaunchesForTest
} from './daemon-rust-pty-host-telemetry-event'

describe('observeDaemonRustPtyHostLaunch', () => {
  afterEach(() => {
    trackMock.mockReset()
    resetObservedDaemonRustPtyHostLaunchesForTest()
  })

  it('deduplicates by launchNonce and attemptId, retries pre-init drops, coerces future details, and ignores malformed payloads', () => {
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
      reason: 'spawn_error',
      detail: 'connect_failed'
    })
    expect(trackMock).toHaveBeenLastCalledWith({
      daemon: 'terminal_host',
      outcome: 'fallback_node',
      reason: 'spawn_error',
      detail: 'connect_failed'
    })
    observeDaemonRustPtyHostLaunch(idB, { attemptId: 1, outcome: 'launched', reason: 'ok' })
    expect(trackMock).toHaveBeenCalledTimes(4)

    // Forward-compat: unknown future string details coerce to 'other' instead of dropping the event.
    observeDaemonRustPtyHostLaunch(idA, {
      attemptId: 3,
      outcome: 'fallback_node',
      reason: 'spawn_error',
      detail: 'future_daemon_detail'
    })
    expect(trackMock).toHaveBeenCalledTimes(5)
    expect(trackMock).toHaveBeenLastCalledWith({
      daemon: 'terminal_host',
      outcome: 'fallback_node',
      reason: 'spawn_error',
      detail: 'other'
    })

    // Older daemons (undefined) or malformed payloads are ignored without throwing.
    observeDaemonRustPtyHostLaunch(idA, undefined)
    observeDaemonRustPtyHostLaunch(idA, { attemptId: 4, outcome: 'launched', reason: 'bogus' })
    observeDaemonRustPtyHostLaunch(null, { attemptId: 4, outcome: 'launched', reason: 'ok' })
    expect(trackMock).toHaveBeenCalledTimes(5)
  })

  it('classifies launch and handover errors without throwing on hostile inputs', () => {
    const spawnEnoent = Object.assign(new Error('spawn /bin/missing ENOENT'), {
      code: 'ENOENT',
      syscall: 'spawn'
    })
    expect(classifyRustPtyHostLaunchError(spawnEnoent)).toBe('spawn_failed')
    expect(classifyRustPtyHostLaunchError(new Error('connect ECONNREFUSED'))).toBe('connect_failed')
    expect(classifyRustPtyHostLaunchError(new Error('orca-terminal-host bridge is closed'))).toBe(
      'connect_failed'
    )
    expect(classifyRustPtyHostLaunchError(new Error('exited (code=1)'))).toBe('exited_early')
    expect(classifyRustPtyHostLaunchError(Object.create(null))).toBe('other')

    expect(
      classifyHandoverFailureDetail(
        new Error('Timed out connecting to detached orca-terminal-host'),
        'import'
      )
    ).toBe('connect_timeout')
    expect(
      classifyHandoverFailureDetail(new DaemonConnectionLostError('Connection lost'), 'export')
    ).toBe('connect_failed')
    expect(classifyHandoverFailureDetail(Object.create(null), 'import')).toBe('adopt_failed')
  })
})
