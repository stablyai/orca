// A create's tab, for the person its creator named before the chat existed.
import type { NewChatTabPerson, TabPerson } from '../../../../../bots/team-share/teammate-rules'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { stampHomeChatActsFor } from '../../../../../bots/team-share/bot-share-chats'
import type { PreparedStructuredAgentSessionCreate } from './structured-agent-session-create'

type PersonTab = NonNullable<PreparedStructuredAgentSessionCreate['tab']> & { person: TabPerson }

/** No one's create has no tab. A teammate's own list, or no one's, founds the chat with no host tab
 *  row, so no restore of the owner's tabs can ever show it. A person's own create (`stampsActsFor`)
 *  is stamped with whom it acts for before it is founded (`stampHomeChatActsFor`). */
export function withCreateTabPerson(
  runtime: Pick<OrcaRuntimeService, 'teammateChatList' | 'bots' | 'getOrchestrationDb'>,
  prepared: PreparedStructuredAgentSessionCreate,
  person: NewChatTabPerson,
  stampsActsFor: true | undefined
): Omit<PreparedStructuredAgentSessionCreate, 'tab'> & { tab: PersonTab | null } {
  const tab = person === 'no-one' || !prepared.tab ? null : { ...prepared.tab, person }
  if (stampsActsFor && tab) {
    const sessionId = prepared.attachParams.envelope.sessionId
    stampHomeChatActsFor(runtime, tab.workspaceId, sessionId, tab.person)
  }
  const hidden =
    person === 'no-one' || (tab !== null && runtime.teammateChatList(tab.person, tab.workspaceId))
  return hidden
    ? { ...prepared, tab, attachParams: { ...prepared.attachParams, hostTab: false } }
    : { ...prepared, tab }
}
