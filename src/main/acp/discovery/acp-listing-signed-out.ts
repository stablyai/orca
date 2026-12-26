import { errorMessage } from '../../../shared/errors/error-message'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { isAcpAuthRequiredCodeError } from '../protocol/acp-session-call'
import { acpAuthenticationRequired } from '../turns/acp-prompt-failure'
import type { AcpModelListing } from './acp-model-discovery-policy'
import { AgentModelCatalogUnavailableError } from '../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'

const isAcpListingSignedOut = (dialect: AcpDialect, error: unknown): boolean =>
  isAcpAuthRequiredCodeError(error, dialect.nonAuthServerError) ||
  acpAuthenticationRequired(dialect, error)

/** A plain error when a refusal may only mean the sign-in lives in a project. */
export function acpListingFailure(
  spec: Pick<AcpLaunchSpec, 'agent' | 'dialect'>,
  listing: AcpModelListing,
  error: unknown
): unknown {
  return listing.kind === 'session' &&
    listing.signInMayComeFromProject &&
    isAcpListingSignedOut(spec.dialect, error)
    ? new Error(`${spec.agent} could not list its models outside a project: ${errorMessage(error)}`)
    : error
}

// A listing often reaches a signed-out server before any chat sends; telling the spec lets a chat
// offer its sign-in choices without a failed send first.
export const signedOutAsUnavailable =
  (dialect: AcpDialect, answerSignIn?: (signedIn: boolean) => void) => (error: unknown) => {
    if (!isAcpListingSignedOut(dialect, error)) {
      throw error
    }
    answerSignIn?.(false)
    throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
  }
