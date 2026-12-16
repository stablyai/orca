// Minimal desktop ChatAdapter and inbound message types used by step 3 admission (design section 3.2).
import type { Bot } from '../../shared/bot-types'
import {
  LOCAL_CONNECTOR_CAPABILITIES,
  type ChatCapabilities,
  type LocalConnectorSource
} from './capabilities'

export type SenderRole = 'owner' | 'member'
export type AdmissionNoticeKind = 'not_allowed' | 'bot_paused'
export type ChatBot = Pick<Bot, 'name' | 'paused' | 'members'>
export type ChatPlace = {
  readonly kind: 'dm' | 'group'
  readonly chatId: string
  readonly threadId?: string
}
export type OwnerPlaceTarget = {
  readonly source: LocalConnectorSource
  readonly externalId: string
  readonly label: string
  /** Epoch ms when the owner was last seen on this connector; 0 when unknown. */
  readonly lastUsedAt: number
}
export type ChatAuthor = { readonly id: string; readonly name?: string; readonly fromBot?: boolean }

export type InboundMessage = {
  readonly accountId: string
  readonly place: ChatPlace
  readonly author: ChatAuthor
  readonly text: string | null
  readonly hasContent?: boolean
  readonly mentioned?: boolean
  readonly addressedToOther?: boolean
  readonly bufferTeammate?: boolean
  readonly botSenderId?: string | null
}

export type ChatAdapter = {
  readonly source: LocalConnectorSource
  readonly can: ChatCapabilities
  /** True when only the owner may ask and unauthorized senders are dropped silently (iMessage 1:1). */
  readonly ownerOnly?: boolean
  /** Resolves the paired owner DM destination for proactive posts on this adapter, if paired. */
  ownerPlace?(botId: string): Promise<OwnerPlaceTarget | null> | OwnerPlaceTarget | null
}

export const LOCAL_CHAT_ADAPTERS: Record<LocalConnectorSource, ChatAdapter> = {
  lark: { source: 'lark', can: LOCAL_CONNECTOR_CAPABILITIES.lark },
  telegram: { source: 'telegram', can: LOCAL_CONNECTOR_CAPABILITIES.telegram },
  imessage: { source: 'imessage', can: LOCAL_CONNECTOR_CAPABILITIES.imessage, ownerOnly: true }
}
