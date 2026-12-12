import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteRuntimePtyRecoveryState } from './remote-runtime-pty-recovery-state'
import { REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS } from './remote-runtime-pty-recovery-limits'

describe('RemoteRuntimePtyRecoveryState parked-retry hook and fresh window', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs the parked retry’s hook before announcing the attempt, and the retry after', () => {
    const order: string[] = []
    const recovery = new RemoteRuntimePtyRecoveryState(() => order.push('change'))
    const epoch = recovery.begin()
    recovery.parkRetryForExternalTrigger(
      epoch,
      () => order.push('retry'),
      () => order.push('hook')
    )
    order.length = 0

    expect(recovery.retryNow()).toBe(true)
    expect(order).toEqual(['hook', 'change', 'retry'])
  })

  it.each([
    [
      'rescheduled',
      (recovery: RemoteRuntimePtyRecoveryState, epoch: number) => {
        recovery.schedule(epoch, () => {})
      }
    ],
    [
      'discarded',
      (recovery: RemoteRuntimePtyRecoveryState, _epoch: number, retry: () => void) => {
        recovery.discardPendingRetry(retry)
      }
    ]
  ])('drops the hook with its retry once the retry is %s', (_label, replace) => {
    const hook = vi.fn()
    const retry = vi.fn()
    const recovery = new RemoteRuntimePtyRecoveryState()
    const epoch = recovery.begin()
    recovery.parkRetryForExternalTrigger(epoch, retry, hook)
    replace(recovery, epoch, retry)

    expect(recovery.hasPendingRetry(retry)).toBe(false)
    recovery.retryNow()
    vi.runOnlyPendingTimers()
    expect(hook).not.toHaveBeenCalled()
  })

  it('opens a fresh window for an explicit retry while automatic recovery still runs', () => {
    const recovery = new RemoteRuntimePtyRecoveryState()
    const epoch = recovery.begin()
    recovery.parkRetryForExternalTrigger(epoch, () => {})
    vi.advanceTimersByTime(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS - 1_000)

    expect(recovery.retryNow({ freshWindow: true })).toBe(true)
    expect(recovery.currentEpoch).toBe(epoch + 1)
    expect(recovery.attemptCount).toBe(0)
    vi.advanceTimersByTime(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS - 1_000)
    expect(recovery.currentPhase).toBe('recovering')
    vi.advanceTimersByTime(1_000)
    expect(recovery.currentPhase).toBe('disconnected')
  })
})
