import { describe, expect, it } from 'vitest'
import {
  DECISIVE_PROBE_TIMEOUT_MS,
  RpcSessionLivenessWatchdog,
  type RpcSessionIdentity
} from './rpc-session-liveness-watchdog'

describe('RpcSessionLivenessWatchdog voluntary focus probe recency', () => {
  it('skips non-decisive focus probes within voluntaryProbeMinIntervalMs of inbound traffic, while preserving decisive and post-background probes', () => {
    let now = 10_000
    const sent: string[] = []
    const session: RpcSessionIdentity = {}
    const watchdog = new RpcSessionLivenessWatchdog({
      transport: 'direct',
      idleProbeMs: null,
      voluntaryProbeMinIntervalMs: 10_000,
      now: () => now,
      sendProbe: (_identity, id) => {
        sent.push(id)
        return true
      },
      terminate: () => {}
    })

    watchdog.start(session)

    // Focus right after auth/inbound skips probing.
    now = 12_000
    watchdog.probeNow(session)
    expect(sent).toHaveLength(0)

    // Fresh inbound traffic resets the recency window.
    watchdog.noteAuthenticatedInbound(session)
    now = 21_999
    watchdog.probeNow(session)
    expect(sent).toHaveLength(0)

    // Once quiet for voluntaryProbeMinIntervalMs, focus probes again.
    now = 22_000
    watchdog.probeNow(session)
    expect(sent).toHaveLength(1)
    watchdog.noteProbeReply(session, sent[0]!)
    watchdog.noteAuthenticatedInbound(session)

    // Decisive network-change probe is NOT skipped by recent inbound traffic.
    now = 22_500
    watchdog.probeNow(session, DECISIVE_PROBE_TIMEOUT_MS)
    expect(sent).toHaveLength(2)
    watchdog.noteProbeReply(session, sent[1]!)
    watchdog.noteAuthenticatedInbound(session)

    // Post-background probe is NOT skipped by recent inbound traffic.
    now = 22_600
    watchdog.probeAfterBackground(session, DECISIVE_PROBE_TIMEOUT_MS)
    expect(sent).toHaveLength(3)
    watchdog.noteProbeReply(session, sent[2]!)

    // Backward wall-clock jump fails safe and probes instead of suppressing.
    now = 1_000
    watchdog.probeNow(session)
    expect(sent).toHaveLength(4)

    watchdog.stop(session)
  })
})
