import { readProviderRelayCutKeys } from '../protocol/daemon-provider-relay-protocol'
import type { ProviderRelay } from './provider-relay'

export type ProviderRelayAckWireFlags = {
  cut?: unknown
  held?: unknown
  cutKeys?: unknown
  savedThrough?: unknown
}

/** An ack's untrusted wire flags, as its relay takes them. */
export function readProviderRelayAckFlags(
  flags: ProviderRelayAckWireFlags | undefined
): Parameters<ProviderRelay['ack']>[2] {
  return {
    cut: flags?.cut === true,
    held: flags?.held === true,
    cutKeys: flags?.cutKeys === undefined ? undefined : readProviderRelayCutKeys(flags.cutKeys),
    ...(Number.isSafeInteger(flags?.savedThrough)
      ? { savedThrough: Number(flags?.savedThrough) }
      : {})
  }
}
