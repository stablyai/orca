import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { isAcpAuthRequiredCodeError } from '../protocol/acp-session-call'
import { acpAuthenticationRequired } from '../turns/acp-prompt-failure'
import { AgentModelCatalogUnavailableError } from '../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'

// A listing often reaches a signed-out server before any chat sends; telling the spec lets a chat
// offer its sign-in choices without a failed send first.
export const signedOutAsUnavailable =
  (dialect: AcpDialect, answerSignIn?: (signedIn: boolean) => void) => (error: unknown) => {
    if (!(
      isAcpAuthRequiredCodeError(error, dialect.nonAuthServerError) ||
      acpAuthenticationRequired(dialect, error)
    )) {
      throw error
    }
    answerSignIn?.(false)
    throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
  }
