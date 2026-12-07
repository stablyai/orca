import type { AgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import { signInChangeKind } from './agent-session-reader-reset-words'

// Failures whose host text is exactly their fact's words, so the row can be reworded from the fact.
const FACT_WORDED_KINDS = new Set([
  'notSignedIn',
  'savedConversationMissing',
  'claudeBackgroundSessionOwned',
  'pluginInputRequired',
  'modelUnavailable',
  'providerUnavailable',
  'providerSafetyStopped',
  'providerResponseFailed',
  'permissionCheckUnavailable',
  'sessionRestoredWithHistory'
])

/** The surface a notice's text was worded for from its fact, when only the fact describes it. */
export function nativeChatNoticeFactSurface(
  text: string,
  failure: AgentSessionFailureFact | undefined,
  agentName: string | undefined
): 'row' | 'rejection' | undefined {
  if (!failure) {
    return undefined
  }
  if (FACT_WORDED_KINDS.has(failure.kind)) {
    return (['row', 'rejection'] as const).find(
      (surface) => text === agentSessionFailureSentence(failure, surface, { agentName })
    )
  }
  // Its fact says it all, so its words never depend on matching clock-dependent host text.
  return signInChangeKind(failure.kind) ? 'row' : undefined
}
