import { isPlainRecord } from '#shared/validation/plain-record'

/** `opencode-go` is a /connect Go key; `opencode` is the OpenCode Console sign-in, scoped by org, or a
 *  saved key that names none. */
export type OpenCodeGoStoredCredential =
  | { status: 'found'; integration: 'opencode-go'; key: string }
  | { status: 'found'; integration: 'opencode'; key: string; orgId?: string }
  | { status: 'missing' }

export type OpenCodeGoStoredCredentialRead = OpenCodeGoStoredCredential | { status: 'unreadable' }

export function openCodeGoStoredCredentialUnreadable(): OpenCodeGoStoredCredentialRead {
  return { status: 'unreadable' }
}

const TOKEN_RE = /^[\x21-\x7e]+$/
const ORG_ID_RE = /^[A-Za-z0-9_-]+$/

function isValidToken(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length >= 1 && value.length <= 4096 && TOKEN_RE.test(value)
  )
}

// Validate structured-clone replies at the worker boundary; values become HTTP header text.
export function parseOpenCodeGoStoredCredential(value: unknown): OpenCodeGoStoredCredential | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (value.status === 'missing') {
    return { status: 'missing' }
  }
  if (value.status === 'found' && isValidToken(value.key)) {
    if (value.integration === 'opencode-go') {
      return { status: 'found', integration: 'opencode-go', key: value.key }
    }
    if (value.integration === 'opencode' && value.orgId === undefined) {
      return { status: 'found', integration: 'opencode', key: value.key }
    }
    if (
      value.integration === 'opencode' &&
      typeof value.orgId === 'string' &&
      value.orgId.length >= 1 &&
      value.orgId.length <= 256 &&
      ORG_ID_RE.test(value.orgId)
    ) {
      return {
        status: 'found',
        integration: 'opencode',
        key: value.key,
        orgId: value.orgId
      }
    }
  }
  return null
}
