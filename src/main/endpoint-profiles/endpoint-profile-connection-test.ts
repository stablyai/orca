import {
  endpointModelsUrl,
  parseEndpointModelIds
} from '../../shared/endpoint-profiles/endpoint-profile-url'
import type {
  EndpointProfile,
  EndpointProfileTestResult
} from '../../shared/endpoint-profiles/endpoint-profile-types'
import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'

const REQUEST_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 1024 * 1024

function authHeaders(profile: EndpointProfile): Record<string, string> {
  return profile.protocol === 'anthropic'
    ? { 'x-api-key': profile.apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${profile.apiKey}` }
}

/** Lists the endpoint's models. Errors name the status or failure kind only, never the key or response. */
export async function testEndpointProfileConnection(
  profile: EndpointProfile
): Promise<EndpointProfileTestResult> {
  if (/[\r\n]/.test(profile.apiKey)) {
    return { ok: false, error: 'The API key must be a single line' }
  }
  let url: string
  try {
    url = endpointModelsUrl(profile.protocol, profile.baseUrl)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid base URL' }
  }
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  let response: Response
  try {
    response = await getMainHttpClient().fetch(url, {
      method: 'GET',
      headers: { ...authHeaders(profile), Accept: 'application/json' },
      redirect: 'error',
      credentials: 'omit',
      signal
    })
  } catch {
    return {
      ok: false,
      error: signal.aborted ? 'The endpoint did not answer in time' : 'Could not reach the endpoint'
    }
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return response.status === 401 || response.status === 403
      ? { ok: false, error: `The endpoint rejected the API key (HTTP ${response.status})` }
      : { ok: false, error: `The endpoint answered HTTP ${response.status}` }
  }
  try {
    const models = parseEndpointModelIds(
      await readFetchResponseJsonWithinLimit<unknown>(response, MAX_RESPONSE_BYTES)
    )
    return models
      ? { ok: true, models }
      : { ok: false, error: 'The endpoint did not return a model list' }
  } catch {
    return { ok: false, error: 'The endpoint did not return a readable model list' }
  }
}
