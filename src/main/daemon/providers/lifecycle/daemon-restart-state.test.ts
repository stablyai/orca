import { expect, it } from 'vitest'
import {
  DaemonRestartConflictError,
  runCoalescedDaemonRestart,
  type RestartDaemonResult
} from './daemon-restart-state'

it('shares one restart only for the same approved primary, relay and stop policy', async () => {
  const primary = { pid: 10, startedAtMs: 100, launchNonce: 'primary' }
  const relay = { pid: 11, startedAtMs: 200, launchNonce: 'relay' }
  const options = { confirmedDaemon: primary, confirmedRelay: relay }
  const pending = Promise.withResolvers<RestartDaemonResult>()
  const run = () => pending.promise
  const first = runCoalescedDaemonRestart(options, run)
  try {
    expect(runCoalescedDaemonRestart({ ...options, confirmedRelay: { ...relay } }, run)).toBe(first)
    for (const different of [
      {},
      { expectedDaemonPid: primary.pid },
      { ...options, endpointMayBeGone: true },
      { ...options, confirmedRetired: { ...primary, launchNonce: 'retired' } },
      { ...options, confirmedRelay: { ...relay, launchNonce: 'next' } },
      { ...options, confirmedDaemon: { ...primary, launchNonce: 'next' } }
    ]) {
      await expect(runCoalescedDaemonRestart(different, run)).rejects.toBeInstanceOf(
        DaemonRestartConflictError
      )
    }
  } finally {
    pending.resolve({ status: 'restarted', killedCount: 1 })
    await first
  }
})
