// The people the cloud stamped on a message, as the askers its turn acts for.
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorMessageAsker } from '../../shared/connector-message-asker'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '../../shared/bots/bot-acts-for'
import { storedConnectorAsker } from '../../shared/connector-message-asker'
import type { ConversationOpener } from '../external-conversations/external-conversation-types'

// Every source's conversation id starts with its workspace (the cloud's botConversationId).
export function workspaceOf(externalId: string): string | null {
  return externalId.split(':')[0] || null
}

export function stampedPerson(
  asker: ConnectorMessageAsker,
  workspaceId: string | null
): BotRequestAsker {
  return {
    kind: 'person',
    source: asker.source,
    userId: asker.userId,
    ...(asker.name ? { name: asker.name } : {}),
    workspaceId,
    // Another Slack app is no person: never the owner, nor a member with their rights.
    role: asker.app ? null : asker.role,
    placeKind: asker.place.kind,
    // Nor is it anyone's linked login.
    ...(asker.viaAccount && !asker.app ? { viaAccount: asker.viaAccount } : {})
  }
}

/** Who asked the messages a message carried in: its turn is held to them too. */
export function carriedAskersOf(
  body: AgentJournalItemBody,
  workspaceId: string | null
): BotRequestAsker[] {
  return body.kind === 'message'
    ? (body.carriedAskers ?? []).map((asker) =>
        asker ? stampedPerson(asker, workspaceId) : { kind: 'unknown' }
      )
    : []
}

/** Whom a connector conversation's new chat acts for, from the delivery that opens it, as its first
 *  message will say (`firstMessageActsFor`): the cloud's asker; a memory source's turn, the owner;
 *  else someone Orca can't name. */
export function connectorOpenerActsFor(opener: ConversationOpener): BotRequestAsker[] {
  const { key, asker, memorySource } = opener
  const stored = asker ? storedConnectorAsker(key.source, asker) : undefined
  return stored
    ? [stampedPerson(stored, workspaceOf(key.externalId))]
    : memorySource
      ? [...OWNER_ACTS_FOR]
      : [{ kind: 'unknown' }]
}
