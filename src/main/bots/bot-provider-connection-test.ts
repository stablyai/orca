import {
  classifyProviderHttpFailure,
  redactProviderRequestId,
  redactProviderSecrets,
  type BotProviderErrorCode
} from '../../shared/bots/bot-provider-errors'
import {
  providerEffectiveBaseUrl,
  validateProviderBaseUrl
} from '../../shared/bots/bot-provider-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { BotProviderCredentialStore } from './bot-provider-credentials'
import type { BotProviderStore } from './bot-provider-store'

const DEFAULT_TEST_MODEL = 'claude-3-5-haiku-latest'
const CONNECTION_TEST_TIMEOUT_MS = 15_000
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export const CONNECTION_TEST_BILLING_DISCLAIMER =
  'Connection succeeded. This confirms endpoint reachability and API key authentication only; it does not confirm promotional API credit billing.'

export type BotProviderConnectionTestResult =
  | {
      ok: true
      providerId: string
      baseUrl: string
      model: string
      statusCode: number
      requestId: string | null
      billingDisclaimer: string
    }
  | {
      ok: false
      providerId: string
      code: BotProviderErrorCode
      message: string
      statusCode?: number
      requestId: string | null
      retryable: boolean
    }

export type TestBotProviderConnectionInput = {
  providerId: string
  modelOverride?: string
  executionHostId?: string
  providers: BotProviderStore
  credentials: BotProviderCredentialStore
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function buildMessagesEndpoint(normalizedBaseUrl: string): string {
  return normalizedBaseUrl.endsWith('/v1')
    ? `${normalizedBaseUrl}/messages`
    : `${normalizedBaseUrl}/v1/messages`
}

/** Tests a configured provider with redirect: 'manual' so credentials are never forwarded across origins. */
export async function testBotProviderConnection(
  input: TestBotProviderConnectionInput
): Promise<BotProviderConnectionTestResult> {
  const executionHostId = input.executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const provider = await input.providers.get(input.providerId)
  if (!provider) {
    return {
      ok: false,
      providerId: input.providerId,
      code: 'missing_provider_config',
      message: `Provider "${input.providerId}" does not exist.`,
      requestId: null,
      retryable: false
    }
  }

  const effectiveBaseUrl = providerEffectiveBaseUrl(provider)
  const urlCheck = validateProviderBaseUrl(effectiveBaseUrl)
  if (!urlCheck.ok) {
    return {
      ok: false,
      providerId: provider.id,
      code: 'invalid_base_url',
      message: urlCheck.reason,
      requestId: null,
      retryable: false
    }
  }

  const apiKey = await input.credentials.read({
    providerId: provider.id,
    credentialRef: provider.credentialRef,
    executionHostId
  })
  if (!apiKey) {
    const isRemote = executionHostId !== LOCAL_EXECUTION_HOST_ID
    return {
      ok: false,
      providerId: provider.id,
      code: isRemote ? 'remote_credential_missing' : 'missing_credential',
      message: isRemote
        ? `Provider "${provider.displayName}" has no credential bound on execution host "${executionHostId}".`
        : `Provider "${provider.displayName}" has no API key saved on this device.`,
      requestId: null,
      retryable: false
    }
  }

  const endpoint = buildMessagesEndpoint(urlCheck.normalizedUrl)
  const origin = new URL(endpoint).origin
  const model = input.modelOverride?.trim() || provider.defaultModel || DEFAULT_TEST_MODEL
  const fetchFn = input.fetchImpl ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? CONNECTION_TEST_TIMEOUT_MS)

  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        'x-api-key': apiKey
      },
      body: JSON.stringify({
        model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }]
      })
    })

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location')
      let targetOrigin: string | null = null
      if (location) {
        try {
          targetOrigin = new URL(location, endpoint).origin
        } catch {
          targetOrigin = null
        }
      }
      return {
        ok: false,
        providerId: provider.id,
        code: 'redirect_blocked',
        statusCode: response.status,
        requestId: redactProviderRequestId(
          response.headers.get('request-id') ??
            response.headers.get('x-request-id') ??
            response.headers.get('anthropic-request-id'),
          [apiKey]
        ),
        retryable: false,
        message:
          targetOrigin && targetOrigin !== origin
            ? `Blocked cross-origin redirect from ${origin} to ${targetOrigin} to prevent credential forwarding.`
            : `Blocked HTTP ${response.status} redirect on provider endpoint; configure the canonical endpoint directly.`
      }
    }

    const bodyText = await response.text()
    const requestId = redactProviderRequestId(
      response.headers.get('request-id') ??
        response.headers.get('x-request-id') ??
        response.headers.get('anthropic-request-id'),
      [apiKey]
    )

    if (!response.ok) {
      const classified = classifyProviderHttpFailure({
        status: response.status,
        body: bodyText,
        headers: response.headers,
        providerId: provider.id,
        secrets: [apiKey]
      })
      return {
        ok: false,
        providerId: provider.id,
        code: classified.code,
        message: classified.message,
        statusCode: classified.statusCode,
        requestId: classified.requestId,
        retryable: classified.retryable
      }
    }

    try {
      const parsed: unknown = JSON.parse(bodyText)
      if (!isJsonRecord(parsed)) {
        throw new Error('Response body is not a JSON object')
      }
      if (parsed.type === 'error' || parsed.error !== undefined) {
        const errMessage =
          isJsonRecord(parsed.error) && typeof parsed.error.message === 'string'
            ? `: ${parsed.error.message}`
            : ''
        throw new Error(`Endpoint returned an error object with HTTP 200${errMessage}`)
      }
      if (
        parsed.type !== 'message' ||
        typeof parsed.id !== 'string' ||
        parsed.id.trim().length === 0 ||
        !Array.isArray(parsed.content) ||
        (parsed.role !== undefined && parsed.role !== 'assistant')
      ) {
        throw new Error(
          'Response body is missing required Anthropic Messages fields (type="message", non-empty id, content array)'
        )
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Invalid Anthropic Messages JSON'
      return {
        ok: false,
        providerId: provider.id,
        code: 'protocol_error',
        message: redactProviderSecrets(
          `Endpoint returned HTTP 200 but body was not a valid Anthropic Messages response (${reason}).`,
          [apiKey]
        ),
        statusCode: response.status,
        requestId,
        retryable: false
      }
    }

    await input.providers.markVerified(provider.id, urlCheck.normalizedUrl)
    return {
      ok: true,
      providerId: provider.id,
      baseUrl: urlCheck.normalizedUrl,
      model,
      statusCode: response.status,
      requestId,
      billingDisclaimer: CONNECTION_TEST_BILLING_DISCLAIMER
    }
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      providerId: provider.id,
      code: 'network_error',
      message: redactProviderSecrets(`Connection failed: ${rawMessage}`, [apiKey]),
      requestId: null,
      retryable: true
    }
  } finally {
    clearTimeout(timer)
  }
}
