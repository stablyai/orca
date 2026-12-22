export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function hasChatGptCredential(tokens: unknown): boolean {
  if (!isRecord(tokens)) {
    return false
  }
  return (
    isNonEmptyString(tokens.access_token) &&
    isNonEmptyString(tokens.id_token) &&
    isNonEmptyString(tokens.refresh_token)
  )
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
