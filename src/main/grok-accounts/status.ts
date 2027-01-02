import type { GrokAccountStatus } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  isGrokAccessTokenFresh,
  readGrokAuthSession
} from '../rate-limits/providers/grok/grok-auth'

export function getGrokAccountStatus(): GrokAccountStatus {
  const readResult = readGrokAuthSession()
  if (readResult.status === 'missing') {
    return {
      signedIn: false,
      email: null,
      teamId: null,
      tokenFresh: false,
      error: null
    }
  }
  if (readResult.status === 'error') {
    return {
      signedIn: false,
      email: null,
      teamId: null,
      tokenFresh: false,
      error: readResult.error
    }
  }
  const session = readResult.session
  return {
    signedIn: true,
    email: session.email,
    teamId: session.teamId,
    tokenFresh: isGrokAccessTokenFresh(session, readResult.cursorIssued),
    usageSupported: !readResult.cursorIssued,
    error: null
  }
}
