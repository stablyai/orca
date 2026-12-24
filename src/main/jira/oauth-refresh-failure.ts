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
