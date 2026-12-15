// Shapes the fake Lark Open API routes read and record (see fake-lark-http.ts).
export type FakeLarkAppConfig = {
  appId: string
  appSecret: string
  botOpenId: string
  botName: string
  activateStatus?: number
  groupMsgMissing?: boolean
  replyInThreadUnsupported?: boolean
  recalledMessageIds?: string[]
  /** Chat ids the bot cannot post to, and the Lark code each answers (230034 invalid receive_id,
   *  230002 bot not in the chat, 230001 generic parameter error, …). */
  chatSendCodes?: Record<string, number>
  reactionError?: { httpStatus: number; code: number; msg: string }
  patchError?: { httpStatus: number; code: number; msg: string }
  sendErrors?: { msgType?: string; httpStatus: number; code: number; msg: string }[]
  chats?: { chatId: string; name: string; members: { openId: string; name: string }[] }[]
}

export type RecordedMessageOp = {
  kind: 'send' | 'reply' | 'patch' | 'delete'
  messageId: string
  targetId?: string
  /** A send's receive_id_type (open_id addresses the p2p chat that id belongs to). */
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
  uploads: { fileName: string; fileKey: string }[]
  resources: Map<string, FakeLarkResource>
  resourceRequests: { messageId: string; fileKey: string; type?: string }[]
  nextMessageId: (prefix: string) => string
  wsClientConfig: FakeLarkWsClientConfig
  endpointOverrides: FakeLarkEndpointOverride[]
  endpointCalls: { appId: string; locale?: string }[]
}
