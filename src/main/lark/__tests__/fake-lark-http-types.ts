// Shared types for FakeLarkServer HTTP routes and recorded traffic.
import type { FakeLarkChat, FakeLarkListMessagesRequest } from './fake-lark-messages'

export type FakeLarkAppConfig = {
  appId: string
  appSecret: string
  botOpenId: string
  botName: string
  activateStatus?: number
  groupMsgMissing?: boolean
  sendAsBotMissing?: boolean
  scopes?: { scope_name: string; grant_status: number }[]
  scopesError?: { httpStatus: number; code: number; msg: string }
  replyInThreadUnsupported?: boolean
  recalledMessageIds?: string[]
  /** Refuses the next reply only. */
  replyError?: { httpStatus: number; code: number; msg: string }
  /** Refuses the next private cards, one each. */
  privateCardErrors?: { httpStatus: number; code: number; msg: string }[]
  reactionError?: { httpStatus: number; code: number; msg: string }
  deleteReactionError?: { httpStatus: number; code: number; msg: string }
  /** For the next replies: `lost` posts one and answers 502, `failed` answers 502 only; a promise
   *  holds its answer back. */
  replyFaults?: ('lost' | 'failed' | Promise<void>)[]
  /** Only a reply under such a request id meets a fault. */
  replyFaultsFor?: RegExp
  patchError?: { httpStatus: number; code: number; msg: string }
  sendErrors?: {
    msgType?: string
    httpStatus: number
    code: number | null
    msg: string
    rawBody?: string
  }[]
  fileUploadErrors?: { httpStatus: number; code: number; msg: string }[]
  imageUploadErrors?: { httpStatus: number; code: number; msg: string }[]
  chats?: FakeLarkChat[]
  tenantIds?: string[]
  chatMembersPageSize?: number
  chatMembersError?: { httpStatus: number; code: number; msg: string }
  chatMembersErrors?: { httpStatus: number; code: number; msg: string }[]
  threadMessages?: Record<string, Record<string, unknown>[]>
  messagesById?: Record<string, Record<string, unknown>[]>
  getMessageError?: { httpStatus: number; code: number; msg: string }
  listMessagesError?: { httpStatus: number; code: number; msg: string; delayMs?: number }
  listMessagesDelayMs?: number
}

export type RecordedMessageOp = {
  kind: 'send' | 'reply' | 'patch' | 'delete' | 'private'
  messageId: string
  targetId?: string
  receiveIdType?: string
  msgType?: string
  content?: string
  replyInThread?: boolean
  uuid?: string
}

export type FakeLarkWsClientConfig = {
  PingInterval: number
  ReconnectCount: number
  ReconnectInterval: number
  ReconnectNonce: number
}

export type FakeLarkEndpointOverride =
  | { httpStatus: number; body?: unknown }
  | { code: number; msg?: string }

export type FakeLarkPushAck = {
  ackCode: number
  ackData: unknown
  latencyMs: number
  bizRt?: string
  seqId: bigint
  logId: bigint
  payloadEncoding?: string
  payloadType?: string
}

export type FakeLarkResource = {
  bytes: Buffer
  contentType?: string
  status?: number
  headers?: Record<string, string>
}

export type FakeLarkHttpState = {
  baseUrl: string
  port: number
  apps: Map<string, FakeLarkAppConfig>
  tokens: Map<string, string>
  ops: RecordedMessageOp[]
  reactions: { messageId: string; emojiType: string }[]
  deletedReactions: { messageId: string; reactionId: string }[]
  uploads: { fileName: string; fileKey: string; fileType?: string }[]
  imageUploads: { fileName: string; imageKey: string }[]
  resources: Map<string, FakeLarkResource>
  resourceRequests: { messageId: string; fileKey: string; type?: string }[]
  nextMessageId: (prefix: string) => string
  wsClientConfig: FakeLarkWsClientConfig
  endpointOverrides: FakeLarkEndpointOverride[]
  endpointCalls: { appId: string; locale?: string }[]
  listMessagesRequests: FakeLarkListMessagesRequest[]
  getMessageRequests: { appId: string; messageId: string }[]
  chatMemberRequests: { appId: string; chatId: string }[]
}
