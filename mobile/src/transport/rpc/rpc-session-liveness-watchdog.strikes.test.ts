import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  RpcSessionLivenessWatchdog,
  type RpcSessionIdentity
} from './rpc-session-liveness-watchdog'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each([
  ['direct', 1],
  ['relay', 0]
] as const)('on a stuttering %s link ends %i sessions', (transport, ended) => {
  const session: RpcSessionIdentity = {}
  const terminate = vi.fn()
  const watchdog = new RpcSessionLivenessWatchdog({
    transport,
    sendProbe: () => true,
    terminate
  })
  watchdog.start(session)
  vi.advanceTimersByTime(1_000)
  // Two strikes: silent for the first 4 s, then one frame, then silent for 4 s again.
  watchdog.probeNow(session, 4_000, 2)
  vi.advanceTimersByTime(5_000)
  watchdog.noteAuthenticatedInbound(session)
  vi.advanceTimersByTime(4_500)
  expect(terminate).toHaveBeenCalledTimes(ended)
  watchdog.stop(session)
})
