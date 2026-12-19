import { createContext, useContext } from 'react'
import type { ExecutionHostId } from '../../../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { BotAgent } from '../../../../../../src/shared/bot-types'
import type { BotProposal } from '../../../../../../src/shared/bots/bot-proposal'
import type { BotOfferSourceState } from '../../../../../../src/shared/rpc-contract/bot-remote-offer-params'
import type { BotCardChatBot } from './mobile-bot-card-chat-open'

/** A destination computer reachable from this chat's paired desktop for a remote bot-create offer. */
export type MobileBotCardRemoteDestination = {
  executionHost: ExecutionHostId
  /** `hostBotsKey` for the destination computer's bots list. */
  hostKey: string
  label: string
  /** Scoped RPC client for the destination computer; null when offline or relay is not ready. */
  client: RpcClient | null
  /** Opens a created bot's Home on this destination computer. */
  openBotHome: (bot: BotCardChatBot) => void
  /** Refreshes the destination computer's bot listing so newly created remote bots appear immediately. */
  refreshListing?: () => void
}

/** Where a chat's bot cards act: the chat's own execution host, which runs every bot they name. */
export type MobileBotCardHost = {
  client: RpcClient | null
  /** `hostBotsKey` for the chat's execution host, so a card's edit reaches every screen at once. */
  hostKey: string
  pairedHostId: string
  /** The server the chat runs on; absent for the desktop's own. */
  executionHost?: ExecutionHostId
  /** The computer's name, for Runs on. */
  hostLabel: string
  /** Opens one of a bot's chats on this host, or its Home when that chat can't open. */
  openBotChat: (bot: BotCardChatBot, chatId: string) => void
  /** Opens a bot's Home on this host. */
  openBotHome: (bot: BotCardChatBot) => void
  /** Opens New bot filled from an offer card, held by the chat so it outlives the card's row. */
  editOffer: (offer: MobileBotCardOfferEdit) => void
  /** Resolves a remote offer's destination computer by its Orca installation id. */
  resolveRemoteDestination?: (installationId: string) => MobileBotCardRemoteDestination | null
  /** Opens the Automations page; absent for a chat another server runs, whose automations it doesn't list. */
  openAutomations?: () => void
}

export type MobileBotCardOfferEdit = {
  proposal: BotProposal
  /** The agent the card asks for, else the proposer's; absent when that is one this build doesn't know. */
  agent?: BotAgent
  /** The proposer, when its card asked for `agent`. */
  askedBy?: string
  fromOffer: { botId: string; offerId: string }
  origin: string
  templatePackages: boolean
  /** Present when editing a remote-destination offer: pins the sheet to that computer and settles via remote offer RPCs. */
  remoteDestination?: {
    installationId: string
    destination: MobileBotCardRemoteDestination
    onAccepted: (state: BotOfferSourceState | null) => void
    onFailed?: () => void
  }
}

export const MobileBotCardHostContext = createContext<MobileBotCardHost | null>(null)

export function useMobileBotCardHost(): MobileBotCardHost | null {
  return useContext(MobileBotCardHostContext)
}

/** Where a chat's cards answer its agent. Null outside a chat. */
export type MobileBotCardSend = {
  /** Tells the agent `text`, as if typed; resolves false when the chat refused it. */
  typed: (text: string) => Promise<boolean>
  /** The chat's structured session, which card answers name; null before it has one. */
  sessionId: string | null
}

export const MobileBotCardSendContext = createContext<MobileBotCardSend | null>(null)

/** How a card tells its agent `text`: a card answer, which waits for a running turn, when the host
 *  takes one (`cardAnswer`) and the chat has a session; else typed, which follows the follow-up setting. */
export function mobileBotOfferTell(
  card: MobileBotCardSend | null,
  cardAnswer: ((text: string, sessionId: string) => Promise<boolean>) | null,
  text: string
): Promise<boolean> {
  const sessionId = card?.sessionId
  if (cardAnswer && sessionId) {
    return cardAnswer(text, sessionId)
  }
  return card ? card.typed(text) : Promise.resolve(false)
}
