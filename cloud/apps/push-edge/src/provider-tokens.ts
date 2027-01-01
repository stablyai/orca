import { DurableObject } from 'cloudflare:workers'
import {
  EdgeProviderTokensSchema,
  type EdgeProviderTokens,
  type EdgeProviderTokensRequest
} from '@orca-cloud/push-contract/edge-link-messages'
import type { Env } from './env'
import { askGateway } from './gateway-link'

// Apple refuses a token over an hour old, and one replaced more often than every 20 minutes. This
// leaves half an hour to ride out a gateway that cannot be reached.
const APNS_REFRESH_MS = 30 * 60_000
const FCM_MARGIN_MS = 20 * 60_000
const RETRY_MS = 10_000
const FORCED_REFRESH_GAP_MS = 60_000

type Provider = keyof EdgeProviderTokens

const apnsAge = (tokens: EdgeProviderTokens, now: number): number =>
  tokens.apns ? now - tokens.apns.issuedAt : 0
const fcmLeft = (tokens: EdgeProviderTokens, now: number): number =>
  tokens.fcm ? tokens.fcm.expiresAt - now : 0
// Judged for one provider, so a failure at the other never holds its alerts back.
const isUsable = (tokens: EdgeProviderTokens, provider: Provider, now: number): boolean =>
  provider === 'fcm' ? fcmLeft(tokens, now) > 60_000 : apnsAge(tokens, now) < 55 * 60_000

// One object holds the short-lived Apple and Google tokens for every shard, because Apple expects
// one token at a time. The signing keys never leave the gateway.
export class ProviderTokens extends DurableObject<Env> {
  private tokens: EdgeProviderTokens | null = null
  private readonly replacedAt = { apns: 0, fcm: 0 }
  private failedAt = 0
  // Kept apart, so waiting for Google never delays replacing a refused Apple token.
  private fcmMissedAt = 0
  private pending: Promise<void> | null = null

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    void ctx.blockConcurrencyWhile(async () => {
      this.tokens = (await ctx.storage.get<EdgeProviderTokens>('tokens')) ?? null
    })
  }

  // `rejected`: a token a provider has just refused, which asks for a new one.
  async get(provider: Provider, rejected?: string): Promise<EdgeProviderTokens> {
    const now = Date.now()
    const refused =
      rejected !== undefined &&
      rejected === this.tokens?.[provider]?.token &&
      now - this.replacedAt[provider] > FORCED_REFRESH_GAP_MS
    const usable = !refused && this.tokens !== null && isUsable(this.tokens, provider, now)
    const due =
      refused ||
      !this.tokens ||
      apnsAge(this.tokens, now) >= APNS_REFRESH_MS ||
      (fcmLeft(this.tokens, now) <= FCM_MARGIN_MS && now - this.fcmMissedAt > RETRY_MS)
    if (due && now - this.failedAt > RETRY_MS) {
      this.pending ??= this.refresh(refused ? provider : undefined).finally(() => {
        this.pending = null
      })
      // Alerts do not wait for a new token while the old one still works.
      if (usable) {
        this.ctx.waitUntil(this.pending)
      } else {
        await this.pending
      }
    }
    if (!this.tokens) {
      throw new Error('no provider tokens')
    }
    return this.tokens
  }

  private async refresh(rejected?: Provider): Promise<void> {
    try {
      const request: EdgeProviderTokensRequest = rejected ? { rejected } : {}
      const { apns, fcm } = EdgeProviderTokensSchema.parse(
        await askGateway(this.env, 'provider-tokens', request, 8000)
      )
      const current = this.tokens
      // Google's token can need replacing sooner; Apple's must not change with it.
      const keepsApns =
        current?.apns && rejected !== 'apns' && apnsAge(current, Date.now()) < APNS_REFRESH_MS
      const keptFcm = rejected === 'fcm' ? null : (current?.fcm ?? null)
      this.tokens = { apns: keepsApns ? current.apns : apns, fcm: fcm ?? keptFcm }
      if (!keepsApns) {
        this.replacedAt.apns = Date.now()
      }
      if (fcm) {
        this.replacedAt.fcm = Date.now()
      } else {
        this.fcmMissedAt = Date.now()
        this.report('fcm_token_unavailable')
      }
      await this.ctx.storage.put('tokens', this.tokens)
    } catch (error) {
      this.failedAt = Date.now()
      this.report(error instanceof Error ? error.message.slice(0, 80) : 'unknown')
    }
  }

  private report(error: string): void {
    console.error(JSON.stringify({ event: 'orca_push_edge_tokens_failed', error }))
  }
}
