import type { WebhookEndReporter } from '../webhooks/webhook-call-ends'
import type { ConnectorTurnEvents } from './connector-turn-events'
import type {
  ConnectorBot,
  ConnectorDelivery,
  ConnectorDeliveryResult,
  ConnectorTrigger
} from '#shared/connectors/connector-cloud-contract'
import type { ConnectorTurnAutomation } from '#shared/connectors/connector-trigger-event-contract'
import type { TriggerDelivery } from './connector-triggers'
import type { TurnAutomations } from './connector-turn-automations'
import type { RecordHandled, ThreadMuteOutcome } from './connector-thread-mute'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConnectorAccountTransport } from './connector-transport'
import type { ConnectorWakeSocketFactory } from './polling/connector-wake-socket'
import type { RequestDelivery } from './connector-deliveries'
import type { BotMarkNotes } from '../bots/move/bot-move-server'

export type ConnectorRuntimeKind = 'desktop' | 'serve'

/** What the connector needs from this Orca. */
export type ConnectorMachine = {
  /** The desktop app, or a server: Electron `orca serve` or orcad. */
  runtime: ConnectorRuntimeKind
  orcaVersion: string
  /** Read per hello: the computer's display name (Settings, else macOS ComputerName), never the raw hostname. */
  hostName: () => string
  /** Read per hello: the signed-in Orca account's display name, cut to the contract's length. */
  ownerName?: () => string
  seam: () => ExternalConversationSeam | null
  conversationHost: () => ExternalConversationHost
  bots: () => ConnectorBot[]
  /** What a list says beside its bots about those that ever moved (bot-move-server.ts). */
  botMarks?: {
    said: (account: string) => BotMarkNotes
    heard: (account: string, said: BotMarkNotes, answer: BotMarkNotes) => void
  }
  previewBots?: () => (account: string | null) => ConnectorBot[]
  /** A bounded wait, never rejecting, for what `bots` reads asynchronously: the first hello is whole. */
  beforeFirstHello?: () => Promise<void>
  /** Awaited before each hello: a share list still being written is not said yet. */
  sharesSaved?: () => Promise<void>
  triggers: () => ConnectorTrigger[]
  /** Leaves out what is for a bot that is being moved: it stays unconfirmed. Absent, all are taken. */
  deliveriesToTake?: (raws: readonly unknown[]) => readonly unknown[]
  /** Hands a matched event to its bot automation; false once the automation no longer takes it. */
  runTrigger: (delivery: TriggerDelivery) => Promise<boolean>
  /** The automations a bot's start or send also carries, run in that turn; null for none. */
  turnAutomations?: (entries: readonly ConnectorTurnAutomation[]) => TurnAutomations | null
  /** A request a bot thread's mute handles before the agent (accepted, no turn); null when it goes
   *  on now, 'send' when it goes on once its thread is linked. */
  threadMute?: (
    delivery: RequestDelivery,
    record: RecordHandled,
    carriedBefore?: Promise<boolean>
  ) => ThreadMuteOutcome | null
  /** Tells the bot's owner about one of its hooks; false when the hook isn't this machine's. */
  webhookNotice?: (
    delivery: Extract<ConnectorDelivery, { kind: 'webhook_notice' }>
  ) => Promise<boolean>
  /** Sends a file somebody accepted; false once it is gone. */
  fileWanted?: (delivery: Extract<ConnectorDelivery, { kind: 'file_wanted' }>) => Promise<boolean>
  /** Holds the event for the wake of the bot whose worker owns the pull request, if one here does. */
  prEvent?: (delivery: Extract<ConnectorDelivery, { kind: 'pr_event' }>) => Promise<void>
  /** An invite on a bot's share list signed in as an Orca account; false once the share isn't that email's. */
  shareResolved?: (
    delivery: Extract<ConnectorDelivery, { kind: 'share_resolved' }>
  ) => Promise<boolean>
  /** A teammate's device asked to reach a bot shared with them; false once the share isn't theirs. */
  shareAccept?: (delivery: Extract<ConnectorDelivery, { kind: 'share_accept' }>) => Promise<boolean>
  /** Whether `shareAccept` takes one from a teammate's phone with no computer. */
  takesSharePhones?: () => boolean
  /** A teammate declined a bot shared with them; false once the share isn't theirs. */
  shareDeclined?: (
    delivery: Extract<ConnectorDelivery, { kind: 'share_declined' }>
  ) => Promise<boolean>
  /** Teammates' messages held while this machine was away. `hostKey`, read per hello, is the key they
   *  are sealed to; null (no pairing identity) holds nothing. `deliver` settles once it is written. */
  shareSend?: {
    hostKey: () => string | null
    deliver: (
      delivery: Extract<ConnectorDelivery, { kind: 'share_send' }>
    ) => Promise<ConnectorDeliveryResult>
  }
  /** Records a Slack item-card answer directly on its item; never starts a chat turn. */
  itemAnswer?: (
    delivery: Extract<ConnectorDelivery, { kind: 'item_answer' }>
  ) => Promise<ConnectorDeliveryResult>
  /** The cloud took a hello: what it takes now, the hooks deleted while this machine was away, and
   *  where to report calls that end here without a run. */
  helloAnswered?: (
    answer: { webhookTombstones?: string[] },
    webhookEndsTo: WebhookEndReporter
  ) => void
  /** Signed out or switched account: drop what the linked conversations' cloud was last shown. */
  resetConversations?: () => void
  /** Whether the cloud can bring this machine work, so the connection is held: see hostNeedsConnector. */
  wantsConnection: () => boolean
  // Something a hello lists, or wantsConnection, may have changed: bots, automations or settings.
  onHelloInputsChanged: (listener: () => void) => void
}

/** How the client reaches the cloud as this machine; the credential behind it can change. */
export type ConnectorTransport = Pick<ConnectorAccountTransport, 'call'> &
  Partial<Pick<ConnectorAccountTransport, 'wakeToken'>>

export type ConnectorPollClientOptions = {
  transport: ConnectorTransport
  /** Owned by the caller across clients; this client only sends through it while running. */
  events: ConnectorTurnEvents
  seam: ExternalConversationSeam
  machine: ConnectorMachine
  random?: () => number
  /** Opens wake sockets; tests pass a fake. */
  wakeSocketFactory?: ConnectorWakeSocketFactory
  /** The wake socket said the account's shares changed. */
  onSharesChanged?: () => void
  /** The cloud asked this host to re-send open Slack item-ask cards. */
  onRefillItemAsks?: () => void
  /** The cloud stopped this client, for good. */
  onHalt?: (reason: string) => void
}
