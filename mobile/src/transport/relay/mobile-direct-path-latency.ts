import {
  hostAnsweredStatusProbe,
  hostStatusProbe
} from '../connection/host-status-probe-operations'
import type { RpcClient } from '../rpc/rpc-client-contract'

const LATENCY_SAMPLE_TIMEOUT_MS = 2_000
// Round-trip jitter on a phone is tens of ms, so only a clear gap counts as faster.
const MIN_ADVANTAGE_MS = 15
const MIN_ADVANTAGE_RATIO = 0.25

/** One status round trip on an authenticated session, or null when it did not answer in time. */
export async function sampleRoundTripMs(
  client: RpcClient,
  now: () => number,
  signal?: AbortSignal
): Promise<number | null> {
  const startedAt = now()
  try {
    const reply = await hostStatusProbe.request(
      client,
      { probe: true },
      { timeoutMs: LATENCY_SAMPLE_TIMEOUT_MS, failWhenDisconnected: true, signal }
    )
    return hostAnsweredStatusProbe(reply) ? Math.max(0, now() - startedAt) : null
  } catch {
    return null
  }
}

// A Relay that cannot answer is no reason to stay on it.
export function isDirectMeaningfullyFaster(
  directMs: number | null,
  relayMs: number | null
): boolean {
  if (directMs === null) {
    return false
  }
  if (relayMs === null) {
    return true
  }
  return relayMs - directMs >= Math.max(MIN_ADVANTAGE_MS, relayMs * MIN_ADVANTAGE_RATIO)
}
