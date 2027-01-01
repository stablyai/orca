import { isPlainRecord } from '#shared/validation/plain-record'

/** The OpenCode Console sign-in, scoped by org, or a saved key that names none. */
export type OpenCodeConsoleLogin = { key: string; orgId?: string }

/** `opencode-go` is a /connect Go key, with the Console sign-in saved beside it; `opencode` is that
 *  sign-in alone. */
export type OpenCodeGoStoredCredential =
  | {
      status: 'found'
      integration: 'opencode-go'
      key: string
      consoleLogin?: OpenCodeConsoleLogin
    }
  | ({ status: 'found'; integration: 'opencode' } & OpenCodeConsoleLogin)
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

function parseConsoleLogin(value: unknown): OpenCodeConsoleLogin | null {
  if (!isPlainRecord(value) || !isValidToken(value.key)) {
    return null
  }
  const { key, orgId } = value
  if (orgId === undefined) {
    return { key }
  }
  return typeof orgId === 'string' && orgId.length <= 256 && ORG_ID_RE.test(orgId)
    ? { key, orgId }
    : null
}

// Validate structured-clone replies at the worker boundary; values become HTTP header text.
export function parseOpenCodeGoStoredCredential(value: unknown): OpenCodeGoStoredCredential | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (value.status === 'missing') {
    return { status: 'missing' }
  }
  if (value.status !== 'found') {
    return null
  }
  if (value.integration === 'opencode-go' && isValidToken(value.key)) {
    const consoleLogin = parseConsoleLogin(value.consoleLogin)
    return {
      status: 'found',
      integration: 'opencode-go',
      key: value.key,
      ...(consoleLogin && { consoleLogin })
    }
  }
  const login = value.integration === 'opencode' ? parseConsoleLogin(value) : null
  return login && { status: 'found', integration: 'opencode', ...login }
}
