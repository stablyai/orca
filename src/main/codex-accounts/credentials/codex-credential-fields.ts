import { isPlainRecord } from '../../../shared/validation/plain-record'

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function hasChatGptCredential(tokens: unknown): boolean {
  if (!isPlainRecord(tokens)) {
    return false
  }
  return (
    isNonEmptyString(tokens.access_token) &&
    isNonEmptyString(tokens.id_token) &&
    isNonEmptyString(tokens.refresh_token)
  )
}
