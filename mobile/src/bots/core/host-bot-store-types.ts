import type { BotRowStatus } from '../../../../src/shared/bots/sidebar/bot-row-status'
import type { ConnectorCloudStatus } from '../../../../src/shared/bots/connectors/connector-cloud-status'
import type { PhoneBot } from './host-bots-operations'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { BotOthersWork } from '../../../../src/shared/bots/sharing/bot-others-work'

// Every screen reads a host's bots from here, so the list, a link and a bot's sheet show one answer.
export type HostBotsEntry = {
  listedUpdatedAt: number
  source?: number
  installationId?: string | null
  epoch?: string
  bots: readonly PhoneBot[]
  /** False when the host's Bots switch is off: its list is then empty, though its bots remain. */
  enabled: boolean
  hideBotCreated: boolean
  /** The status the host list rolled up for each bot, which its header shows too. */
  statusByBotId: ReadonlyMap<string, BotRowStatus>
  /** Each bot's Needs you items that aren't stale, by bot id; empty from an older host. */
  needsYou: Readonly<Record<string, number>>
  /** This host's Orca Cloud link. A list that omits it clears a status kept from an older read. */
  connectorStatus?: ConnectorCloudStatus
  /** Its Orca Cloud answers an event in that event's thread; false from an older host. */
  threadReplies: boolean
  /** Each bot's work that is someone else's, as the list read it, which its panel's count leaves out. */
  othersWork?: Readonly<Record<string, BotOthersWork>>
}

export type PendingHostBotRead = {
  source: number
  readers: number
  flight?: { epoch: string; reply: Promise<RpcResponse> }
}
