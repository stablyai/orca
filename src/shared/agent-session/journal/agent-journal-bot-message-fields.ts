import type { AutomationTriggeredBy } from '../../bots/access/bot-acts-for'
import type { BotItemOwner } from '../../bots/items/bot-item-owner'
import type { TookOverNotice } from '../../native-chat/took-over-notice'
import type { ConnectorMessageAsker } from '../../connector-message-asker'
import type { AutomationRunMessage } from '../../automations/automation-run-message'

/** The account whose connector handed the delivery over, its conversation and ids. */
export type AgentJournalConnectorDelivery = {
  account: string
  conversation: { source: string; externalId: string }
  deliveryId: string
  bindingId?: string
  carried?: string[]
  /** The human Slack requests among this delivery and its carried deliveries. */
  directedSlack?: { deliveryId: string; messageRef?: string }[]
}

/** A returned queued message a connector message carries, as Retry addresses it. */
export type AgentJournalCarriedCard = { messageId: string; fingerprint: string }

/** A continuation's claim on the requests a cut owed: the cut it continues (a turn's or a
 *  send's id) and the deliveries that cut answered, as their own stamps. Which rows it holds is
 *  what its admission committed (journal_connector_replies.claim_message_id), never this list. */
export type AgentJournalConnectorClaim = {
  cutTurnId: string
  /** Which cut it is: a restart's, or a usage limit's. */
  cutKind: 'restart' | 'usage_limit'
  origin: AgentJournalConnectorDelivery[]
  /** Connector thread whose report turn this continuation picks up when no outbox row is owed. */
  reportConversation?: { source: string; externalId: string }
  reportAnswerDeliveryId?: string
}

/** What Orca writes on a message it delivers to a bot. */
export type AgentJournalBotMessageFields = {
  /** Present on a message Orca delivered to a bot from Slack, GitHub or Linear: only then does the
   *  chat read its labelled form. `bot-created` is Orca's own first turn to a new bot, drawn as a
   *  notice row. `card-answer` is an owner's click on a setup card: the card's receipt is its only
   *  visible part. `took-over` is Orca's turn handing the bot a workspace, drawn from `tookOver`.
   *  `automation-run` is a bot automation's run, drawn from `automationRun` as the automation's row.
   *  Host-written, like `from`. */
  origin?:
    | 'connector'
    | 'bot-created'
    | 'card-answer'
    | 'took-over'
    | 'automation-run'
    | 'restart-continuation'
  /** Beside `automation-run`: the run as delivered. Host-written, never sent to the agent. */
  automationRun?: AutomationRunMessage
  /** Automations folded into this connector turn (`handledInTurn`) or carried across its continuations. Host-written, never sent to the agent. */
  turnAutomationIds?: string[]
  /** Subset of executing-turn automations with `keepWorkersOpen: true` when delivered, so deleted one-shot runs keep it while executing. Host-written, never sent to the agent. */
  turnAutomationKeepWorkersOpenIds?: string[]
  /** Beside `took-over`: the workspace and the owner's goal, for the chat's divider. Host-written. */
  tookOver?: TookOverNotice
  /** Beside `origin`: who asked and where, for the chat's tag on the message. Host-written. */
  asker?: ConnectorMessageAsker
  /** The conversation whose delivery this message is, as it was when delivered; never rewritten, so
   *  a turn it opens stays that conversation's though the chat is later linked elsewhere.
   *  Host-written, never sent to the agent. */
  connectorConversation?: { source: string; externalId: string }
  /** Every message this one delivered (it and the later ones of its batch) came from a person who
   *  can ask the bot in its Slack thread: only then may its turn leave the thread. Host-written,
   *  never sent to the agent. */
  leaveEligible?: true
  /** The connector delivery this message admits, and the later ones it carries: each gets its
   *  answer or a truthful outcome through the reply outbox. Kept across a queued edit. Host-written,
   *  never sent to the agent. */
  connectorDelivery?: AgentJournalConnectorDelivery
  /** Queued messages of the same conversation that failed to start and this message carries into its
   *  turn, by the content they had when read: its admission settles them, or refuses if any changed.
   *  Host-written, never sent to the agent. */
  carriedCards?: AgentJournalCarriedCard[]
  /** Who asked each message carried in, its own carried ones included; null for one Orca can't
   *  name. The turn acts for the least trusted of them. Host-written, never sent to the agent. */
  carriedAskers?: (ConnectorMessageAsker | null)[]
  /** On a continuation Orca sends after a cut: the requests it answers in the cut's place.
   *  Host-written, never sent to the agent. */
  connectorClaim?: AgentJournalConnectorClaim
  /** Present on a message Orca sent for a bot's automation run: where what the bot learns in its
   *  turn came from, as its memory says it ("Webhook deploys"). Host-written, like `from`. */
  memorySource?: string
  /** Beside `memorySource`: who did the event that started the run, for the record. Host-written. */
  triggeredBy?: AutomationTriggeredBy
  /** Owning bot of an item-mail card preserved across a human queued-message edit. Host-written, never sent to the agent. */
  itemOwner?: BotItemOwner
}
