import type { ProviderRelayCapability } from './daemon-provider-relay-protocol'

export const PROGRESS_CAPABILITIES: readonly ProviderRelayCapability[] = [
  'providerRelay',
  'providerRelayKeep',
  'providerRelayAcks',
  'toolRelayFront',
  'providerRelayTypedDialogs',
  'providerRelayUnendableCap',
  'providerRelayProgress'
]

/** One notice after this cursor advances or its relay disappears; null cancels this watch ID. */
export type ProviderRelayProgressRequest = {
  id: string
  type: 'relayWatch'
  payload: { relayId: string; watchId: string; cursor: [number, number, boolean] | null }
}
