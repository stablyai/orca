import {
  endpointModelsUrl,
  normalizeEndpointBaseUrl,
  parseEndpointModelIds
} from '#shared/endpoint-profiles/endpoint-profile-url'
import { endpointProfilePreset } from '#shared/endpoint-profiles/endpoint-profile-presets'
import type {
  EndpointProfile,
  EndpointProfileTestResult
} from '#shared/endpoint-profiles/endpoint-profile-types'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'

const REQUEST_TIMEOUT_MS = 15_000
// OpenRouter's full list is about 1 MB and growing.
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

/** Claude Code sends a profile's key as a bearer token (ANTHROPIC_AUTH_TOKEN), so the test does too. */
function authHeaders(
  protocol: EndpointProfile['protocol'],
  apiKey: string
): Record<string, string> {
  const bearer = { Authorization: `Bearer ${apiKey}` }
  return protocol === 'anthropic'
    ? { ...bearer, 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : bearer
}

/** Where the profile's models are listed: its own route, or, while it still points at its
 *  preset's endpoint, that preset's OpenAI-compatible one. */
function modelsListing(profile: EndpointProfile): {
  url: string
  protocol: EndpointProfile['protocol']
} {
  const preset = endpointProfilePreset(profile.presetId)
  const listing =
    preset?.modelsBaseUrl &&
    normalizeEndpointBaseUrl(profile.baseUrl) === normalizeEndpointBaseUrl(preset.baseUrl)
      ? preset.modelsBaseUrl
      : undefined
  return listing && profile.protocol === 'anthropic'
    ? { url: endpointModelsUrl('openai', listing), protocol: 'openai' }
    : { url: endpointModelsUrl(profile.protocol, profile.baseUrl), protocol: profile.protocol }
}

/** Lists the endpoint's models. Errors name the status or failure kind only, never the key or response. */
export async function testEndpointProfileConnection(
  profile: EndpointProfile
): Promise<EndpointProfileTestResult> {
  if (/[\r\n]/.test(profile.apiKey)) {
    return { ok: false, error: 'The API key must be a single line' }
  }
  let listing: ReturnType<typeof modelsListing>
  try {
    listing = modelsListing(profile)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid base URL' }
  }
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  let response: Response
  try {
    response = await getMainHttpClient().fetch(listing.url, {
      method: 'GET',
      headers: { ...authHeaders(listing.protocol, profile.apiKey), Accept: 'application/json' },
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
