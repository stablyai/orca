import type { AppState } from '@/store/types'
import {
  agentSenderPublicationPatch as patchAgentSenderPublications,
  deliveredAgentSenderRevision,
  type AgentSenderPublications
} from '../../../../../shared/orchestration/mailbox/agent-sender-publication-patch'
import type { AgentSenderPublication } from '../../../../../shared/orchestration/mailbox/agent-sender-associations'

export { deliveredAgentSenderRevision, type AgentSenderPublications }
type State = Partial<Pick<AppState, 'agentSenderPublicationsByHost'>>

export function agentSenderPublicationPatch(
  state: State,
  host: string,
  scope: string,
  publication: AgentSenderPublication | undefined,
  removed = false
): Partial<State> {
  return patchAgentSenderPublications(state, host, scope, publication, removed)
}
