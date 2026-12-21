const PRE_DELIVERY_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT'
])

export function isJiraRefreshConnectFailure(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth >= 4) {
    return false
  }
  if (error instanceof AggregateError) {
    return (
      error.errors.length > 0 &&
      error.errors.every((entry: unknown) => isJiraRefreshConnectFailure(entry, depth + 1))
    )
  }
  if ('code' in error) {
    return typeof error.code === 'string' && PRE_DELIVERY_CODES.has(error.code)
  }
  return isJiraRefreshConnectFailure(error.cause, depth + 1)
}

export async function isDefiniteJiraRefreshRefusal(response: Response): Promise<boolean> {
  if (response.status === 429 || response.status >= 500) {
    return true
  }
  if (response.status !== 400 && response.status !== 401) {
    return false
  }
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null)
  return (
    typeof body === 'object' &&
    body !== null &&
    'error' in body &&
    (body.error === 'invalid_client' ||
      body.error === 'invalid_request' ||
      body.error === 'unauthorized_client' ||
      body.error === 'unsupported_grant_type' ||
      body.error === 'invalid_scope')
  )
}
