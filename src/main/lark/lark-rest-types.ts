// Public response/record types for the Feishu/Lark Open API REST client.
import type { LarkGroupMsgStatus } from '../../shared/connector-bot-lark-contract'
import type { LarkMessageMention } from './lark-ws-events'

export type LarkBotInfo = { openId: string; appName: string; activateStatus: number }

export type LarkMessageResult = {
  messageId: string
  threadId?: string
  rootId?: string
  chatId?: string
}

export type LarkChatSummary = { chatId: string; name: string; avatar?: string }

export type LarkChatMember = { openId: string; name: string }

export type LarkListedMessage = {
  messageId: string
  rootId?: string
  parentId?: string
  threadId?: string
  chatId?: string
  msgType: string
  createTime?: string
  deleted?: boolean
  senderId?: string
  senderType?: string
  bodyContent?: string
  mentions?: LarkMessageMention[]
}

export type LarkAccessProbeResult = {
  status: 'connected' | 'pending_admin' | 'pending_enable' | 'auth_error'
  botOpenId?: string
  botName?: string
  groupMsgStatus: LarkGroupMsgStatus
  appEnabled?: boolean
  errorCode?: number | null
}
