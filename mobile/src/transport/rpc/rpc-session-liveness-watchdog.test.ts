import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RESUME_PROBE_TIMEOUT_MS,
  RpcSessionLivenessWatchdog
} from './rpc-session-liveness-watchdog'

// A resumed app must not spend the network-change probe budget before redialing: a live splice
// answers at once, while a silent one has to end the session early enough to feel instant.
describe('RpcSessionLivenessWatchdog resume probe', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function watchdog() {
    const sendProbe = vi.fn((_identity: unknown, _id: string) => true)
    const terminate = vi.fn()
    const watch = new RpcSessionLivenessWatchdog({
      transport: 'relay',
      sendProbe,
      terminate,
      // Only the resume probe is under test; an idle timer would replace its budget.
      idleProbeMs: null
    })
    const identity = {}
    watch.start(identity)
    return { watch, identity, sendProbe, terminate }
  }

  it('ends a silent session inside the short resume budget', () => {
    const { watch, identity, terminate } = watchdog()

    watch.probeAfterBackground(identity)
    vi.advanceTimersByTime(RESUME_PROBE_TIMEOUT_MS - 1)
    expect(terminate).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('keeps a session whose resume probe is answered', () => {
    const { watch, identity, sendProbe, terminate } = watchdog()

    watch.probeAfterBackground(identity)
    expect(sendProbe).toHaveBeenCalledTimes(1)
    const probeId = sendProbe.mock.calls[0]?.[1]
    if (typeof probeId !== 'string') {
      throw new Error('resume probe did not carry an id')
    }

    watch.noteProbeReply(identity, probeId)
    vi.advanceTimersByTime(RESUME_PROBE_TIMEOUT_MS * 2)
    expect(terminate).not.toHaveBeenCalled()
  })
})
