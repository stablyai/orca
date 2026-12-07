import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusState } from '../../shared/agent-status/contracts/agent-status-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type {
  ConnectorActsFor,
  ConnectorTurnFor,
  ConnectorTurnOrigin
} from '../../shared/connectors/connector-cloud-contract'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import { typedOnAnotherDevice } from '../bots/bot-typed-in-orca'
import { promptRaisedBy } from './external-conversation-prompt-audience'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'

/** The lead agent's own state; background work can keep the combined row working across turns. */
export function leadOf(row: AgentStatusIpcPayload): {
  state: AgentStatusState
  stateStartedAt: number
} {
  return row.mainAgent ?? row
}

/**
 * The one owner of whether a chat's running turn is its conversation's: a delivery started or joined
 * it, or mail finishing its ask (isConversationReport) opened it. A bot's Chat is also its
 * owner's, so what wakes it stays in Orca. Any other turn, begun in Orca, reaches the thread in no way.
 */
export function conversationOwnsTurn(
  link: Pick<ExternalConversationLink, 'sessionId' | 'bot'>,
  facts: {
    delivered: (sessionId: string) => boolean
    reported: (sessionId: string) => boolean
  }
): boolean {
  return (
    facts.delivered(link.sessionId) ||
    (link.bot?.kind !== 'bot-chat' && facts.reported(link.sessionId))
  )
}

/** Which mail audience a linked chat's running turn may read; null when no audience split applies. */
export function conversationMailReadAudience(
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'sessionId' | 'bot'> | undefined,
  ownedByConversation: boolean,
  opener: AgentJournalRenderItem | null
): 'conversation' | 'orca' | null {
  if (!link) {
    return null
  }
  if (ownedByConversation || promptRaisedBy(link, opener) === 'conversation') {
    return 'conversation'
  }
  return link.bot?.kind === 'bot-chat' ? null : 'orca'
}

/** A chat's turn is its lead's; background work alone is no turn. */
export function conversationWorking(row: AgentStatusIpcPayload | null): boolean {
  return row ? leadOf(row).state === 'working' : false
}

/** Where an ended turn came from, read once per end. An end told just before a send the pause
 *  refused takes no delivery mark: the mark is that send's, and its own end takes it. */
export function chatTurnEndOrigin(
  deps: { chatTurnOrigin: (sessionId: string, turnAt: number | null) => ConnectorTurnOrigin },
  news: { sessionId: string; beforePausedSend?: true },
  turnAt: number | null
): ConnectorTurnOrigin {
  return news.beforePausedSend ? 'local' : deps.chatTurnOrigin(news.sessionId, turnAt)
}

/** Whom an ended chat turn acts for, as its final post tells Orca Cloud: none for a delivery's turn,
 *  whose person the cloud reads from its own record; else the owner only when Orca recorded that the
 *  conversation acts for them (bot-turn-for.ts says why). A delivery is remembered only until a
 *  restart, so the journal must also prove Orca began the turn; unproven, it is someone else's, as a
 *  failed read in bot-turn-for.ts is, never the owner's. */
export function chatTurnFor(
  origin: ConnectorTurnOrigin,
  actsFor: ConnectorActsFor | undefined
): (turn: Pick<EndedChatTurn, 'opener' | 'stamps' | 'typedByAnother'>) => {
  turnFor?: ConnectorTurnFor
} {
  return (turn) => {
    const opened = origin === 'delivery' ? 'delivery' : journalTurnOpening(turn)
    if (opened === 'delivery') {
      return {}
    }
    // A paired device Orca can't place as the owner opened it or steered into it: never the
    // owner's, as bot-turn-for.ts.
    const owner =
      opened === 'local' &&
      actsFor === 'owner' &&
      turn.typedByAnother !== true &&
      !(turn.opener && typedOnAnotherDevice(turn.opener))
    return { turnFor: owner ? 'owner' : 'someone_else' }
  }
}

/** What the turn's journal proves began it: a delivery (a connector's message opened it or it
 *  answered one), Orca (any other message opened it and it answered none), or nothing it can read. */
function journalTurnOpening({
  opener,
  stamps
}: Pick<EndedChatTurn, 'opener' | 'stamps'>): 'delivery' | 'local' | 'unknown' {
  const body = opener?.body
  if (
    stamps?.length ||
    (body?.kind === 'message' &&
      (body.origin === 'connector' ||
        body.connectorDelivery ||
        body.connectorConversation ||
        body.connectorClaim?.origin.length))
  ) {
    return 'delivery'
  }
  return body?.kind === 'message' && stamps ? 'local' : 'unknown'
}

/** A watch begun mid-turn: its working lead's start, unless the row still shows the ended turn's date,
 *  else the turn its host runs. */
export function chatTurnFromRow(
  deps: {
    readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
    turnStartedAt?: (sessionId: string) => number | null
    linkedFor: (paneKey: string) => { link: { sessionId: string } } | null
  },
  dates: { isEnded: (paneKey: string, at: number) => boolean },
  paneKey: string
): number | null {
  const row = deps.readHookRow(paneKey)
  const lead = row?.structuredHost ? leadOf(row) : null
  return lead?.state === 'working' && !dates.isEnded(paneKey, lead.stateStartedAt)
    ? lead.stateStartedAt
    : (deps.turnStartedAt?.(deps.linkedFor(paneKey)?.link.sessionId ?? '') ?? null)
}

/** Why a conversation hears a chat's turn, for a snapshot's trace. */
export function chatTurnHeardBy(
  told: boolean,
  owns: () => boolean,
  delivered: () => boolean
): 'told' | 'delivery' | 'report' | 'none' {
  if (told) {
    return 'told'
  }
  return !owns() ? 'none' : delivered() ? 'delivery' : 'report'
}

/** The same link, not a relink of the pane (a relink is a new link, with its own creation time). */
export function sameLink(
  current: ExternalConversationLink | undefined,
  held: ExternalConversationLink
): boolean {
  return (
    current?.source === held.source &&
    current.externalId === held.externalId &&
    current.sessionId === held.sessionId &&
    current.createdAt === held.createdAt
  )
}

/** The id of the message that opened the turn the chat's host runs now, when it can be read. */
export function chatTurnOpenerOf(
  deps: {
    linkedFor: (paneKey: string) => { link: { sessionId: string } } | null
    turnOpener: (sessionId: string) => { itemId: string } | null
  },
  paneKey: string
): string | undefined {
  const sessionId = deps.linkedFor(paneKey)?.link.sessionId
  return sessionId === undefined ? undefined : deps.turnOpener(sessionId)?.itemId
}
