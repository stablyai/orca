import { cancelUnreadResponseBody } from '../../lib/unread-response-body'

// Proxies, CDNs and gateways answer with HTML; only the auth server's JSON carries a verdict.
export async function readCloudError(
  response: Response
): Promise<{ error?: string; reason?: string }> {
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    await cancelUnreadResponseBody(response)
    return {}
  }
  try {
    const body: unknown = await response.json()
    if (!body || typeof body !== 'object') {
      return {}
    }
    return {
      ...('error' in body && typeof body.error === 'string' ? { error: body.error } : {}),
      // Additive: older auth deployments send no reason.
      ...('reason' in body && typeof body.reason === 'string' ? { reason: body.reason } : {})
    }
  } catch {
    return {}
  }
}
