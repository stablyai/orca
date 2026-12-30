import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import type { MiniMaxEndpoint } from '#shared/settings/global-settings-types'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { parseUsageNumber } from '../usage-number'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import { fetchMiniMaxCosts } from './minimax-costs'
import { makeMiniMaxError } from './minimax-fetcher-data'
import { fetchMiniMaxWithApiKey, MINIMAX_API_KEY_TIMEOUT_MS } from './minimax-request-context'

type MiniMaxBalancePayload = {
  base_resp?: { status_code?: unknown }
  available_amount?: unknown
  currency?: unknown
}

export async function fetchMiniMaxBalance(
  apiKey: string,
  region: MiniMaxEndpoint,
  parentSignal?: AbortSignal,
  mode: 'standard' | 'admin' = 'standard'
): Promise<ProviderRateLimits> {
  const origin = region === 'cn' ? 'https://api.minimax.cn' : 'https://api.minimax.io'
  const defaultCurrency = region === 'cn' ? 'CNY' : 'USD'
  const credentialSource = mode === 'admin' ? 'admin-api-key' : 'api-key'
  const rejectedKey =
    mode === 'admin' ? 'MiniMax rejected the Admin Key' : 'MiniMax rejected the API key'
  const signal = abortSignalWithTimeout(parentSignal, MINIMAX_API_KEY_TIMEOUT_MS)
  let response: Response
  try {
    const result = await fetchMiniMaxWithApiKey({
      apiKey,
      endpoint: origin + (mode === 'admin' ? '/v1/admin/balance' : '/account/query_balance'),
      redirect: 'error',
      signal
    })
    response = result.response
  } catch {
    return makeMiniMaxError('MiniMax balance request failed', 'network', credentialSource)
  }

  if (!response.ok) {
    const retryAfterMs = parseUsageRetryAfterMs(response.headers.get('retry-after'))
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 401 || response.status === 403) {
      return makeMiniMaxError(rejectedKey, 'stale-token', credentialSource)
    }
    if (response.status === 429) {
      const result = makeMiniMaxError('MiniMax balance request was rate-limited', 'rate-limited')
      if (retryAfterMs !== null && result.usageMetadata) {
        result.usageMetadata.retryAtMs = Date.now() + retryAfterMs
      }
      return result
    }
    return makeMiniMaxError(`MiniMax balance service returned HTTP ${response.status}`, 'server')
  }

  try {
    const payload = await readFetchResponseJsonWithinLimit<MiniMaxBalancePayload>(response, 32_768)
    const status = payload?.base_resp?.status_code
    if (status === 1004) {
      return makeMiniMaxError(rejectedKey, 'stale-token', credentialSource)
    }
    if (status === 1013) {
      return makeMiniMaxError('MiniMax balance request was rate-limited', 'rate-limited')
    }
    if (status !== undefined && status !== 0) {
      return makeMiniMaxError('MiniMax could not report the account balance', 'server')
    }
    const total = parseUsageNumber(payload?.available_amount)
    const currencyCode = mode === 'admin' ? payload.currency : defaultCurrency
    if (total !== null && (currencyCode === 'CNY' || currencyCode === 'USD')) {
      const billing =
        mode === 'admin'
          ? await fetchMiniMaxCosts(origin, apiKey, currencyCode, parentSignal)
          : undefined
      return {
        provider: 'minimax',
        session: null,
        weekly: null,
        prepaidBalance: {
          available: total > 0,
          entries: [{ currencyCode, total }],
          ...(billing === undefined ? {} : { billing })
        },
        updatedAt: Date.now(),
        error: null,
        status: 'ok',
        usageMetadata: { source: 'web', lastSuccessfulSource: 'web', credentialSource }
      }
    }
  } catch {
    if (signal.aborted) {
      return makeMiniMaxError('MiniMax balance request was cancelled or timed out', 'network')
    }
  }
  return makeMiniMaxError('MiniMax returned an invalid balance payload', 'parse')
}
