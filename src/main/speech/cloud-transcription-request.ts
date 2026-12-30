import { getMainHttpClient } from '../network/http-client'
import { assertTeamAllowsCloudVoice } from './voice-team-policy'

/** The one request both transcription and the key check send; the main HTTP client follows the app's proxy. */
export function postCloudTranscription(
  url: string,
  apiKey: string,
  form: FormData,
  signal: AbortSignal,
  redirect: RequestRedirect = 'follow'
): Promise<Response> {
  return getMainHttpClient().fetch(url, {
    method: 'POST',
    // Bearer auth only: keep the provider's cookies out of the shared desktop session.
    credentials: 'omit',
    signal,
    redirect,
    // The team can turn cloud voice off while a key loads or before the retry.
    beforeSend: assertTeamAllowsCloudVoice,
    // Local servers that take no key get no Authorization header.
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    body: form
  })
}

/** Keys have many shapes, so this also redacts the exact key sent (unless it's a placeholder like "x"). */
export function redactSpeechApiKey(message: string, apiKey: string): string {
  return (apiKey.length >= 8 ? message.split(apiKey).join('[redacted]') : message)
    .replace(/\b(?:sk|xai)-[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .trim()
}
