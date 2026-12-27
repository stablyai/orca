import { DurableObject } from 'cloudflare:workers'
import {
  EdgeProviderTokensSchema,
  type EdgeProviderTokens,
  type EdgeProviderTokensRequest
} from '@orca-cloud/push-contract/edge-link-messages'
import { deriveEdgeLinkKeys } from '@orca-cloud/push-contract/edge-session-token'
import type { Env } from './env'

// Apple refuses a token over an hour old, and one replaced more often than every 20 minutes. This
// leaves half an hour to ride out a gateway that cannot be reached.
const APNS_REFRESH_MS = 30 * 60_000
const FCM_MARGIN_MS = 20 * 60_000
const RETRY_MS = 10_000
const FORCED_REFRESH_GAP_MS = 60_000

const apnsFresh = ({ apns }: EdgeProviderTokens, now: number): boolean =>
  apns === null || now - apns.issuedAt < APNS_REFRESH_MS
const isFresh = (tokens: EdgeProviderTokens, now: number): boolean =>
  tokens.fcm.expiresAt - FCM_MARGIN_MS > now && apnsFresh(tokens, now)

// One object holds the short-lived Apple and Google tokens for every shard, because Apple expects
// one token at a time. The signing keys never leave the gateway.
export class ProviderTokens extends DurableObject<Env> {
  private tokens: EdgeProviderTokens | null = null
  private fetchedAt = 0
  private failedAt = 0
  private pending: Promise<void> | null = null

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    void ctx.blockConcurrencyWhile(async () => {
      this.tokens = (await ctx.storage.get<EdgeProviderTokens>('tokens')) ?? null
    })
  }

  // `rejected`: a token a provider has just refused, which asks for a new one.
  async get(rejected?: string): Promise<EdgeProviderTokens> {
    const now = Date.now()
    const refused =
      rejected !== undefined &&
      (rejected === this.tokens?.fcm.token || rejected === this.tokens?.apns?.token) &&
      now - this.fetchedAt > FORCED_REFRESH_GAP_MS
    if ((refused || !this.tokens || !isFresh(this.tokens, now)) && now - this.failedAt > RETRY_MS) {
      this.pending ??= this.refresh(rejected).finally(() => {
        this.pending = null
      })
      await this.pending
    }
    if (!this.tokens) {
      throw new Error('no provider tokens')
    }
    return this.tokens
  }

  private async refresh(rejected?: string): Promise<void> {
    try {
      const provider = rejected === this.tokens?.fcm.token ? 'fcm' : 'apns'
      const request: EdgeProviderTokensRequest = rejected ? { rejected: provider } : {}
      const { internalBearer } = await deriveEdgeLinkKeys(this.env.EDGE_LINK_SECRET)
      const response = await fetch(`${this.env.GATEWAY_ORIGIN}/internal/provider-tokens`, {
        method: 'POST',
        headers: { authorization: `Bearer ${internalBearer}`, 'content-type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(8000)
      })
      if (!response.ok) {
        throw new Error(`status ${response.status}`)
      }
      const { apns, fcm } = EdgeProviderTokensSchema.parse(await response.json())
      const current = this.tokens
      // Google's token can need replacing sooner; Apple's must not change with it.
      const keepsApns =
        current?.apns && current.apns.token !== rejected && apnsFresh(current, Date.now())
      this.tokens = { apns: keepsApns ? current.apns : apns, fcm }
      this.fetchedAt = Date.now()
      await this.ctx.storage.put('tokens', this.tokens)
    } catch (error) {
      this.failedAt = Date.now()
      console.error(
        JSON.stringify({
          event: 'orca_push_edge_tokens_failed',
          error: error instanceof Error ? error.message.slice(0, 80) : 'unknown'
        })
      )
    }
  }
}
