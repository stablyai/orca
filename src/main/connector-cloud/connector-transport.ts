import type { z } from 'zod'
import { CONNECT_ACCOUNT_CHANGED } from '#shared/connectors/connector-cloud-contract'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRequestGuard } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { mainSessionFetch } from '../network/main-session-fetch'
import { getActiveOrcaSessionAccount } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { isBackgroundRefreshSuspended } from '../power/system-power-lifecycle'
import {
  requestConnector,
  UNREADABLE_ANSWER,
  type ConnectorFailure,
  type ConnectorRequest,
  type ConnectorResult
} from './connector-cloud-request'

// Renew early so a token cannot lapse between the check and the request.
const TOKEN_RENEWAL_MARGIN_MS = 60_000

// On an answer whose call moved a bot to this computer from one that is away.
const BOT_MOVED_HEADER = 'x-orca-bot-moved'

export type ConnectorToken = {
  connectorToken: string
  expiresAt: number
  /** The wake socket's own token, minted with this one by an auth service that issues it. */
  wakeToken?: { token: string; expiresAt: number } | undefined
}

/** Asks Orca's auth service for a short-lived connector token as this machine's signed-in account. */
/** A wake token; `none` when the auth service issues none, `failed` when no mint succeeded just now. */
export type ConnectorWakeTokenResult = { token: string } | 'none' | 'failed'

type ConnectorTokenMintOptions = { background?: boolean }

export type ConnectorTokenMint = (
  options?: ConnectorTokenMintOptions
) => Promise<ConnectorResult<ConnectorToken>>

/**
 * Watches one call for diagnostics: the call's own lifetime (it can wait on a token mint or renewal
 * between requests) and each HTTP request it actually sends. Changes nothing about the call.
 */
export type ConnectorCallObserver = {
  callStarted(): void
  callSettled(): void
  /** `renewal`: the second request, after a 401 and a fresh token. */
  requestStarted(renewal: boolean): void
  requestSettled(status: number | 'network' | 'aborted'): void
  /** The call sent nothing more because no token could be minted. */
  noRequest(reason: 'token'): void
}

export type ConnectorCallOptions = Pick<ConnectorRequest, 'method' | 'timeoutMs' | 'signal'> & {
  requests?: ConnectorCallObserver | undefined
  /** The caller's authority to send, checked again after each token wait. */
  beforeSend?: () => ConnectorFailure | undefined
  /** This call moved a bot to this computer. A hello never listens, so it can't bring on another. */
  onBotMoved?: (() => void) | undefined
  /** Proactive background poll/hello calls defer token renewal while the system is suspended. */
  background?: boolean
}

/** The connector's linked account and the live session must both authorize setup. */
export function connectorSessionMatches(
  expectedAccountId: string,
  connectorAccount: string | null | undefined
): boolean {
  return (
    connectorAccount === expectedAccountId && getActiveOrcaSessionAccount() === expectedAccountId
  )
}

/** Check the desktop account when the transport is about to send the request. */
export function guardPairedSlackSetupDispatch(
  expectedAccountId: string,
  readDesktopConnectorAccount: () => string | null
): RuntimeRequestGuard {
  return async () => () => {
    if (!connectorSessionMatches(expectedAccountId, readDesktopConnectorAccount())) {
      throw new RemoteRuntimeClientError(
        CONNECT_ACCOUNT_CHANGED,
        'The desktop Orca account changed before Slack setup was sent.'
      )
    }
  }
}

/** Calls to the connector with a connector token, the way the relay is reached with relay tokens. */
export class ConnectorAccountTransport {
  private token: ConnectorToken | null = null
  private pending: Promise<ConnectorResult<ConnectorToken>> | null = null

  constructor(
    private readonly origin: string,
    private readonly mint: ConnectorTokenMint,
    private readonly fetchImpl: typeof globalThis.fetch = mainSessionFetch,
    private readonly now: () => number = Date.now,
    // Every body as it leaves, whichever path sends it (connector-item-links.ts).
    private readonly outbound?: (path: string, body: unknown) => Promise<unknown>
  ) {}

  /** An authorized call; a 401 mints one new token and tries once more. */
  async call<TSchema extends z.ZodType>(
    path: string,
    body: unknown,
    schema: TSchema,
    options: ConnectorCallOptions = {}
  ): Promise<ConnectorResult<z.infer<TSchema>>> {
    const { requests } = options
    requests?.callStarted()
    try {
      const sent = this.outbound ? await this.outbound(path, body) : body
      if (options.signal?.aborted) {
        return UNREADABLE_ANSWER
      }
      const mintOptions: ConnectorTokenMintOptions = { background: Boolean(options.background) }
      const token = await this.ensure(mintOptions)
      if (!token.ok) {
        requests?.noRequest('token')
        return token
      }
      const result = await this.send(token.value, path, sent, schema, options, false)
      if (result.ok || result.status !== 401) {
        return result
      }
      const revoked = options.signal?.aborted ? UNREADABLE_ANSWER : options.beforeSend?.()
      if (revoked) {
        return revoked
      }
      // Drop only the refused token; a concurrent call may already hold its replacement.
      if (this.token === token.value) {
        this.token = null
      }
      const renewed = await this.ensure(mintOptions)
      if (!renewed.ok) {
        requests?.noRequest('token')
        return renewed
      }
      return await this.send(renewed.value, path, sent, schema, options, true)
    } finally {
      requests?.callSettled()
    }
  }

  private async send<TSchema extends z.ZodType>(
    token: ConnectorToken,
    path: string,
    body: unknown,
    schema: TSchema,
    { requests, beforeSend, onBotMoved, ...options }: ConnectorCallOptions,
    renewal: boolean
  ): Promise<ConnectorResult<z.infer<TSchema>>> {
    const revoked = options.signal?.aborted ? UNREADABLE_ANSWER : beforeSend?.()
    if (revoked) {
      return revoked
    }
    const url = `${this.origin}${path}`
    // Counted here: requestConnector makes exactly one fetch.
    requests?.requestStarted(renewal)
    let settled: number | 'network' | 'aborted' = 'network'
    const watched = requests ?? onBotMoved
    const fetchImpl: typeof globalThis.fetch = watched
      ? async (input, init) => {
          try {
            const response = await this.fetchImpl(input, init)
            settled = response.status
            if (response.headers.get(BOT_MOVED_HEADER) === '1') {
              onBotMoved?.()
            }
            return response
          } catch (error) {
            settled = init?.signal?.aborted ? 'aborted' : 'network'
            throw error
          }
        }
      : this.fetchImpl
    try {
      return await requestConnector(
        { ...options, fetchImpl, url, body, token: token.connectorToken },
        schema
      )
    } finally {
      requests?.requestSettled(settled)
    }
  }

  /**
   * The wake token, renewed with the connector token when refused or under a minute from expiry.
   */
  async wakeToken(renew: boolean): Promise<ConnectorWakeTokenResult> {
    const stale = (token: ConnectorToken | null): boolean =>
      renew ||
      (token?.wakeToken !== undefined &&
        token.wakeToken.expiresAt - TOKEN_RENEWAL_MARGIN_MS <= this.now())
    if (stale(this.token)) {
      this.token = null
    }
    const token = await this.ensure({ background: true })
    if (!token.ok) {
      return 'failed'
    }
    const { wakeToken } = token.value
    return wakeToken ? { token: wakeToken.token } : 'none'
  }

  private async ensure(
    options: ConnectorTokenMintOptions = { background: false }
  ): Promise<ConnectorResult<ConnectorToken>> {
    const cached = this.token
    if (cached && cached.expiresAt - TOKEN_RENEWAL_MARGIN_MS > this.now()) {
      return { ok: true, value: cached }
    }
    if (options.background && isBackgroundRefreshSuspended()) {
      return UNREADABLE_ANSWER
    }
    // Concurrent calls share one mint.
    if (!this.pending) {
      const mint = this.mint(options)
        .then((minted) => {
          if (minted.ok && this.pending === mint) {
            this.token = minted.value
          }
          return minted
        })
        .finally(() => {
          if (this.pending === mint) {
            this.pending = null
          }
        })
      this.pending = mint
    }
    return await this.pending
  }

  /** The next call mints anew: a token speaks for the team that was selected when it was minted. */
  forgetToken(): void {
    this.token = null
    this.pending = null
  }
}
