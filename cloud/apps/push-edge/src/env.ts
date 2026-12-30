import type { AlertShard } from './push-shard'
import type { ProviderRelay } from './provider-request'
import type { ProviderTokens } from './provider-tokens'

export type Env = {
  SHARD: DurableObjectNamespace<AlertShard>
  PROVIDER_TOKENS: DurableObjectNamespace<ProviderTokens>
  PROVIDER_RELAY: DurableObjectNamespace<ProviderRelay>
  METRICS?: AnalyticsEngineDataset
  // Secret shared with the push gateway (push-contract/edge-session-token.ts).
  EDGE_LINK_SECRET: string
  // The gateway's origin, for provider tokens and receipts it issued.
  GATEWAY_ORIGIN: string
  FCM_PROJECT_ID: string
  APNS_TOPIC: string
  // Never change on a live deployment: it moves hosts away from their shard's state.
  SHARD_COUNT: string
  // Who is served here: these fingerprints, plus this share of the rest. A host outside both is
  // signed out on its next send, and the gateway takes it back.
  EDGE_PERCENT: string
  EDGE_HOSTS?: string
  // Local tests only: stand-ins for the providers.
  APNS_ORIGIN?: string
  FCM_ORIGIN?: string
}
