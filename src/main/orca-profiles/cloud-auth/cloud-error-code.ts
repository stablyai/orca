// Proxies, CDNs and gateways answer with HTML; only the auth server's JSON carries a verdict.
export function cloudErrorCodeFromBody(bodyText: string): string | undefined {
  try {
    const body: unknown = JSON.parse(bodyText)
    return body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error
      : undefined
  } catch {
    return undefined
  }
}
