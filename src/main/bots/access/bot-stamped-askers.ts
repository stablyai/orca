// The people the cloud stamped on a message, as the askers its turn acts for.
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorMessageAsker } from '#shared/connector-message-asker'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { storedConnectorAsker } from '#shared/connector-message-asker'
import {
  slackPlaceOfConversation,
  type SlackConversationLike
} from '#shared/connectors/slack-place'
import type { ConversationOpener } from '../../external-conversations/external-conversation-types'

/** The workspace of a conversation: validated Slack team id for Slack (never an opaque `trigger:`
 *  prefix), and the leading structured segment for other sources. */
export function workspaceOfConversation(conversation: SlackConversationLike): string | null {
  if (conversation.source === 'slack') {
    return slackPlaceOfConversation(conversation)?.teamId ?? null
  }
  if (conversation.externalId.startsWith('trigger:')) {
    return null
  }
  return conversation.externalId.split(':')[0] || null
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
    ...(asker.viaAccount && !asker.app ? { viaAccount: asker.viaAccount } : {}),
    ...(asker.sharedAccount && !asker.app ? { sharedAccount: asker.sharedAccount } : {}),
    ...(asker.via ? { relayed: true as const } : {})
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
    ? [stampedPerson(stored, workspaceOfConversation(key))]
    : memorySource
      ? [...OWNER_ACTS_FOR]
      : [{ kind: 'unknown' }]
}

/** Whom a Dispatch's stamp (`acts_for`) names. */
export function stampedActsFor(stamp: string): BotRequestAsker[] {
  try {
    const parsed: unknown = JSON.parse(stamp)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the Dispatch insert writes it, copied from an acts-for record
    return Array.isArray(parsed) ? (parsed as BotRequestAsker[]) : [{ kind: 'unknown' }]
  } catch {
    // An unreadable stamp names no one, which reaches only the owner's own items.
    return [{ kind: 'unknown' }]
  }
}
