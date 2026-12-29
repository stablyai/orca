// A create's tab, for the person its creator named before the chat existed.
import type { NewChatTabPerson, TabPerson } from '../../../../../bots/team-share/teammate-rules'
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import type { ChatTabsPart } from '../../../../session-tabs/chat/chat-tabs-part'
import {
  stampHomeChatActsFor,
  type ChatAuthor
} from '../../../../../bots/team-share/bot-share-chats'

export type { ChatAuthor }
import type { PreparedStructuredAgentSessionCreate } from './structured-agent-session-create'
import type { AgentSessionAttachParams } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'

type PersonTab = NonNullable<PreparedStructuredAgentSessionCreate['tab']> & { person: TabPerson }

/** No one's create has no tab. A teammate's own list, or no one's, founds the chat with no host tab
 *  row, so no restore of the owner's tabs can ever show it. A person's own create (`stampsActsFor`)
 *  is stamped with whom it acts for before it is founded (`withAttachPerson`). */
export function withCreateTabPerson(
  runtime: AttachPersonRuntime,
  prepared: PreparedStructuredAgentSessionCreate,
  person: NewChatTabPerson,
  { stampsActsFor, author }: { stampsActsFor?: true; author?: ChatAuthor }
): Omit<PreparedStructuredAgentSessionCreate, 'tab'> & { tab: PersonTab | null } {
  const tab = person === 'no-one' || !prepared.tab ? null : { ...prepared.tab, person }
  const workspaceId = prepared.tab?.workspaceId ?? prepared.attachParams.location.workspaceId
  const attachParams =
    person === 'no-one'
      ? { ...prepared.attachParams, hostTab: false as const }
      : withAttachPerson(runtime, prepared.attachParams, workspaceId, person, stampsActsFor, author)
  return { ...prepared, tab, attachParams }
}

type AttachPersonRuntime = {
  parts: {
    bots: Pick<RuntimeBotsPart, 'records'>
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    chats: Pick<ChatTabsPart, 'teammateChatList'>
  }
}

/** A person's chat, made or attached at any location: stamped with whom it acts for when it is
 *  their own (`stampHomeChatActsFor`, a no-op on a chat that has its record), and founded with no
 *  host tab row when it is in a teammate's own list. */
export function withAttachPerson(
  runtime: AttachPersonRuntime,
  attachParams: AgentSessionAttachParams,
  workspaceId: string,
  person: TabPerson,
  stampsActsFor: true | undefined,
  /** The owner viewing `person`'s workspace (`chatAuthorOf`): his chat, in their list. */
  author?: ChatAuthor
): AgentSessionAttachParams {
  // Only a call that may found a chat (no fence) can make a new one to stamp.
  if (stampsActsFor && attachParams.envelope.expectedRuntimeFence === null) {
    stampHomeChatActsFor(runtime, workspaceId, attachParams.envelope.sessionId, person, author)
  }
  return runtime.parts.chats.teammateChatList(person, workspaceId)
    ? { ...attachParams, hostTab: false }
    : attachParams
}
