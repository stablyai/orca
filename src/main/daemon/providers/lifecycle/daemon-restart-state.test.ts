import { expect, it } from 'vitest'
import {
  DaemonRestartConflictError,
  runCoalescedDaemonRestart,
  type RestartDaemonResult
} from './daemon-restart-state'

it('shares one restart only for the same approved primary, relay and stop policy', async () => {
  const primary = { pid: 10, startedAtMs: 100, launchNonce: 'primary' }
  const relay = { pid: 11, startedAtMs: 200, launchNonce: 'relay' }
  const retired = { protocol: 68, suffix: undefined, owner: { ...primary, launchNonce: 'retired' } }
  const options = { confirmedDaemon: primary, confirmedRelay: relay, confirmedRetired: [retired] }
  const pending = Promise.withResolvers<RestartDaemonResult>()
  const run = () => pending.promise
  const first = runCoalescedDaemonRestart(options, run)
  try {
    expect(runCoalescedDaemonRestart({ ...options, confirmedRelay: { ...relay } }, run)).toBe(first)
    for (const different of [
      {},
      { expectedDaemonPid: primary.pid },
      { ...options, endpointMayBeGone: true },
      { ...options, confirmedRetired: undefined },
      { ...options, confirmedRetired: [{ ...retired, protocol: 69 }] },
      { ...options, confirmedRetired: [{ ...retired, suffix: 'primary-ho' as const }] },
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
