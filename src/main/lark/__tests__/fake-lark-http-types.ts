// Shared fixture types for FakeLarkServer HTTP routes.

export type FakeLarkListedMessage = {
  message_id: string
  thread_id?: string
  root_id?: string
  parent_id?: string
  chat_id?: string
  msg_type: string
  create_time?: string
  sender?: { id?: string; sender_type?: string }
  body?: { content?: string }
}

export type FakeLarkAppConfig = {
  appId: string
  appSecret: string
  botOpenId: string
  botName: string
  activateStatus?: number
  groupMsgMissing?: boolean
  replyInThreadUnsupported?: boolean
  recalledMessageIds?: string[]
  reactionError?: { httpStatus: number; code: number; msg: string }
  deleteReactionError?: { httpStatus: number; code: number; msg: string }
  patchError?: { httpStatus: number; code: number; msg: string }
  deleteError?: { httpStatus: number; code: number; msg: string }
  sendErrors?: { msgType?: string; httpStatus: number; code: number; msg: string }[]
  chats?: { chatId: string; name: string; members: { openId: string; name: string }[] }[]
  messages?: Record<string, FakeLarkListedMessage[]>
}

export type RecordedMessageOp = {
  kind: 'send' | 'reply' | 'patch' | 'delete'
  messageId: string
  targetId?: string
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
  uploads: { fileName: string; fileKey: string }[]
  resources: Map<string, FakeLarkResource>
  resourceRequests: { messageId: string; fileKey: string; type?: string }[]
  nextMessageId: (prefix: string) => string
  wsClientConfig: FakeLarkWsClientConfig
  endpointOverrides: FakeLarkEndpointOverride[]
  endpointCalls: { appId: string; locale?: string }[]
}
