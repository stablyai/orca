import type { CursorAccountStatus } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { CursorAuthReadResult } from '../rate-limits/providers/cursor/cursor-auth'
import { isCursorSessionTokenExpired } from '../rate-limits/providers/cursor/cursor-session-token'

function signedOut(error: string | null): CursorAccountStatus {
  return {
    signedIn: false,
    email: null,
    displayName: null,
    credentialSource: null,
    planType: null,
    tokenFresh: false,
    error
  }
}

export function cursorAccountStatus(readResult: CursorAuthReadResult): CursorAccountStatus {
  if (readResult.status !== 'ok') {
    return {
      ...signedOut(readResult.status === 'error' ? readResult.error : null),
      ...(readResult.status === 'error' && readResult.failureKind === 'keychain-permission-needed'
        ? { keychainPermissionNeeded: true }
        : {})
    }
  }
  const session = readResult.session
  return {
    signedIn: true,
    email: session.email,
    displayName: session.displayName,
    credentialSource: session.source,
    planType: session.membershipType,
    tokenFresh: !isCursorSessionTokenExpired(session.token),
    error: null
  }
}
