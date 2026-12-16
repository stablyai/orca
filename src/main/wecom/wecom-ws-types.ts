// The frames this connector reads and writes, structurally typed so the SDK's own types can differ.
export type WeComChatType = 'single' | 'group'

export type WeComMixedItem = {
  msgtype?: string
  text?: { content?: string }
  image?: unknown
  file?: unknown
}

export type WeComInboundBody = {
  /** Unique per callback: the platform's own dedupe key. */
  msgid?: string
  aibotid?: string
  chattype?: string
  /** Only group chats carry one; a single chat's conversation is the sender's user id. */
  chatid?: string
  from?: { userid?: string }
  msgtype?: string
  create_time?: number
  text?: { content?: string }
  quote?: WeComInboundBody
  image?: unknown
  file?: unknown
  mixed?: { msg_item?: WeComMixedItem[] }
  /** The platform's own speech-to-text transcript, when it made one. */
  voice?: { content?: string }
}

export type WeComInboundFrame = {
  reqId: string
  body: WeComInboundBody
}

export type WeComEventBody = {
  msgid?: string
  event?: { eventtype?: string; [key: string]: unknown }
}

export type WeComEventFrame = {
  reqId: string
  body: WeComEventBody
}

export type WeComReplyBody =
  | { msgtype: 'stream'; stream: { id: string; finish?: boolean; content?: string } }
  | { msgtype: 'markdown'; markdown: { content: string } }
  | { msgtype: 'text'; text: { content: string } }
