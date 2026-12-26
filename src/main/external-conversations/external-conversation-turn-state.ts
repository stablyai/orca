import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusState } from '../../shared/agent-status/contracts/agent-status-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type {
  ConnectorActsFor,
  ConnectorTurnFor,
  ConnectorTurnOrigin
} from '../../shared/connectors/connector-cloud-contract'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import { typedOnAnotherDevice } from '../bots/turns/bot-typed-in-orca'
import { sameConversation } from './external-conversation-links'
import type { ConversationKey } from './external-conversation-types'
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

/** Tracks which conversation was told of a pane's running turn so a replacement link never inherits it. */
export class ToldTurns {
  private readonly entries = new Map<string, { owned: boolean; key?: ConversationKey }>()

  hasAny = (paneKey: string): boolean => this.entries.has(paneKey)

  set(paneKey: string, owned: boolean, link?: ConversationKey): void {
    this.entries.set(paneKey, {
      owned,
      ...(link ? { key: { source: link.source, externalId: link.externalId } } : {})
    })
  }

  forLink(link: Pick<ExternalConversationLink, 'paneKey' | 'source' | 'externalId'>) {
    const entry = this.entries.get(link.paneKey)
    return entry && (!entry.key || sameConversation(entry.key, link)) ? entry : null
  }

  takeForLink(link: Pick<ExternalConversationLink, 'paneKey' | 'source' | 'externalId'>) {
    const entry = this.forLink(link)
    this.entries.delete(link.paneKey)
    return entry
  }

  delete = (paneKey: string): boolean => this.entries.delete(paneKey)
  clear = (): void => this.entries.clear()
}

/** Tracks asynchronously settling turn ends per pane; each release is idempotent and scoped to its reset epoch. */
export class TurnEndSettler {
  private counts = new Map<string, number>()

  has(paneKey: string): boolean {
    return this.counts.has(paneKey)
  }

  begin(
    paneKey: string,
    onDone: () => void
  ): { finish: () => void; track: (work: Promise<unknown>) => void } {
    const counts = this.counts
    counts.set(paneKey, (counts.get(paneKey) ?? 0) + 1)
    let done = false
    const finish = () => {
      if (done) {
        return
      }
      done = true
      const next = (counts.get(paneKey) ?? 0) - 1
      if (next > 0) {
        counts.set(paneKey, next)
      } else {
        counts.delete(paneKey)
      }
      onDone()
    }
    return {
      finish,
      track: (work) => {
        void work
          .catch((error: unknown) => console.warn('[connector] settling turn end failed', error))
          .finally(finish)
      }
    }
  }

  clear(): void {
    this.counts = new Map()
  }
}
