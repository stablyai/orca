import type { DingTalkCredentials } from './dingtalk-credentials'
import { DINGTALK_BOT_TOPIC } from './dingtalk-message'

const API = 'https://api.dingtalk.com'
const API_TIMEOUT_MS = 15_000

type DingTalkRequests = {
  '/v1.0/gateway/connections/open': DingTalkCredentials & {
    ua: string
    subscriptions: { type: 'CALLBACK'; topic: typeof DINGTALK_BOT_TOPIC }[]
  }
  '/v1.0/oauth2/accessToken': { appKey: string; appSecret: string }
  '/v1.0/robot/oToMessages/batchSend': {
    robotCode: string
    userIds: string[]
    msgKey: 'sampleMarkdown'
    msgParam: string
  }
}

class DingTalkHttpError extends Error {
  constructor(readonly status: number) {
    super(`dingtalk_http_${status}`)
  }
}

const NOT_CONNECTED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'])

function rejectedBeforeDelivery(error: unknown): boolean {
  if (error instanceof DingTalkHttpError) {
    return error.status === 401 || error.status === 403 || error.status === 429
  }
  const cause: unknown = error instanceof Error ? error.cause : undefined
  return (
    cause instanceof Error &&
    'code' in cause &&
    typeof cause.code === 'string' &&
    NOT_CONNECTED.has(cause.code)
  )
}

async function post<Path extends keyof DingTalkRequests>(
  path: Path,
  body: DingTalkRequests[Path],
  signal: AbortSignal,
  token?: string,
  request: typeof fetch = fetch
): Promise<Record<string, unknown>> {
  const response = await request(`${API}${path}`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      ...(token ? { 'x-acs-dingtalk-access-token': token } : {})
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT_MS)])
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new DingTalkHttpError(response.status)
  }
  const bodyJson: unknown = await response.json()
  if (!isResponseObject(bodyJson)) {
    throw new Error('dingtalk_invalid_response')
  }
  return bodyJson
}

function isResponseObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export async function openDingTalkStream(
  credentials: DingTalkCredentials,
  signal: AbortSignal
): Promise<URL> {
  const { endpoint, ticket } = await post(
    '/v1.0/gateway/connections/open',
    {
      ...credentials,
      ua: 'orca-dingtalk',
      subscriptions: [{ type: 'CALLBACK', topic: DINGTALK_BOT_TOPIC }]
    },
    signal
  )
  if (typeof endpoint !== 'string' || typeof ticket !== 'string' || !ticket) {
    throw new Error('dingtalk_invalid_gateway_response')
  }
  const url = new URL(endpoint)
  if (
    url.protocol !== 'wss:' ||
    !url.hostname.endsWith('.dingtalk.com') ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw new Error('dingtalk_invalid_stream_endpoint')
  }
  url.searchParams.set('ticket', ticket)
  return url
}

export class DingTalkOpenApi {
  private token: { value: string; expires: number } | undefined

  constructor(
    private readonly credentials: DingTalkCredentials,
    private readonly request: typeof fetch = fetch
  ) {}

  private async accessToken(signal: AbortSignal): Promise<string> {
    if (this.token && this.token.expires > Date.now()) {
      return this.token.value
    }
    const { accessToken, expireIn } = await post(
      '/v1.0/oauth2/accessToken',
      {
        appKey: this.credentials.clientId,
        appSecret: this.credentials.clientSecret
      },
      signal,
      undefined,
      this.request
    )
    if (
      typeof accessToken !== 'string' ||
      !accessToken ||
      typeof expireIn !== 'number' ||
      expireIn <= 0
    ) {
      throw new Error('dingtalk_invalid_token_response')
    }
    this.token = { value: accessToken, expires: Date.now() + Math.max(0, expireIn - 60) * 1000 }
    return accessToken
  }

  async sendMarkdown(
    staffId: string,
    text: string,
    signal: AbortSignal,
    attempt: { begin: () => Promise<void>; rejected: () => Promise<void> }
  ): Promise<void> {
    for (let tries = 0; ; tries++) {
      const token = await this.accessToken(signal)
      signal.throwIfAborted()
      await attempt.begin()
      if (signal.aborted) {
        await attempt.rejected()
        signal.throwIfAborted()
      }
      try {
        await this.postMarkdown(staffId, text, signal, token)
        return
      } catch (error) {
        if (rejectedBeforeDelivery(error)) {
          await attempt.rejected()
        }
        if (error instanceof DingTalkHttpError && (error.status === 401 || error.status === 403)) {
          this.token = undefined
          if (tries === 0) {
            continue
          }
        }
        throw error
      }
    }
  }

  private async postMarkdown(
    staffId: string,
    text: string,
    signal: AbortSignal,
    token: string
  ): Promise<void> {
    const reply = await post(
      '/v1.0/robot/oToMessages/batchSend',
      {
        robotCode: this.credentials.clientId,
        userIds: [staffId],
        msgKey: 'sampleMarkdown',
        msgParam: JSON.stringify({ title: 'Orca', text })
      },
      signal,
      token,
      this.request
    )
    if (
      typeof reply.processQueryKey !== 'string' ||
      !reply.processQueryKey ||
      ['invalidStaffIdList', 'flowControlledStaffIdList', 'filteredStaffIdList'].some(
        (key) => reply[key] !== undefined && (!Array.isArray(reply[key]) || reply[key].length)
      )
    ) {
      throw new Error('dingtalk_recipient_not_confirmed')
    }
  }
}
