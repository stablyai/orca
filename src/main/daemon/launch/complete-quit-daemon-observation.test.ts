import { expect, it, vi } from 'vitest'
import { inspectDaemonProcessIdentity } from '../endpoint/identity/daemon-pid-identity'
import {
  daemonObservationEnded,
  observeDaemon,
  type DaemonObservations
} from './complete-quit-daemon-observation'

vi.mock('../endpoint/identity/daemon-process-inspection', () => ({
  inspectProcessLiveness: () => ({ status: 'live' })
}))

vi.mock('../endpoint/identity/daemon-pid-identity', () => ({
  inspectDaemonProcessIdentity: vi.fn()
}))

it('distinguishes reused PIDs from unverifiable daemon identities', async () => {
  const observed: DaemonObservations = new Map()
  const initial = {
    pid: 123,
    startedAtMs: 1,
    launchNonce: 'first',
    socketPath: 'socket',
    tokenPath: 'token'
  }
  observeDaemon(observed, initial)
  observeDaemon(observed, { ...initial, startedAtMs: 2, launchNonce: 'next' })
  expect(observed.size).toBe(2)

  vi.mocked(inspectDaemonProcessIdentity)
    .mockResolvedValueOnce('mismatch')
    .mockResolvedValueOnce('unknown')
  await expect(daemonObservationEnded(initial)).resolves.toBe(true)
  await expect(daemonObservationEnded(initial)).resolves.toBe(false)
  expect(inspectDaemonProcessIdentity).toHaveBeenCalledWith(
    initial.pid,
    initial.socketPath,
    initial.tokenPath,
    initial.startedAtMs,
    undefined,
    undefined,
    initial.launchNonce
  )
})
