import { cancelUnreadResponseBody } from '../lib/unread-response-body'

export async function readProviderJsonResponse<T>(
  response: Response,
  provider: string
): Promise<T> {
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (mediaType === 'text/html' || mediaType === 'application/xhtml+xml') {
    await cancelUnreadResponseBody(response)
    throw new Error(`${provider} returned HTML instead of JSON (HTTP ${response.status})`)
  }
  try {
    return (await response.json()) as T
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`${provider} returned invalid JSON (HTTP ${response.status})`)
    }
    throw error
  }
}
