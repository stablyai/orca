// WeCom Smart Bot long-connection wire protocol (https://developer.work.weixin.qq.com/document/path/101833).

export const WECOM_WS_CMD = {
  SUBSCRIBE: 'aibot_subscribe',
  HEARTBEAT: 'ping',
  RESPOND_MSG: 'aibot_respond_msg',
  SEND_MSG: 'aibot_send_msg',
  UPLOAD_MEDIA_INIT: 'aibot_upload_media_init',
  UPLOAD_MEDIA_CHUNK: 'aibot_upload_media_chunk',
  UPLOAD_MEDIA_FINISH: 'aibot_upload_media_finish',
  MSG_CALLBACK: 'aibot_msg_callback',
  EVENT_CALLBACK: 'aibot_event_callback'
} as const

export type WeComWsFrame = {
  cmd?: string
  headers?: { req_id?: string }
  body?: Record<string, unknown>
  errcode?: number
  errmsg?: string
}

export type WeComInboundMessage = {
  msgid: string
  aibotid: string
  chatid?: string
  chattype: 'single' | 'group'
  from: { userid: string }
  create_time?: number
  msgtype: string
  text?: { content: string }
  image?: { url: string; aeskey?: string }
  voice?: { content: string }
  file?: { url: string; aeskey?: string }
  video?: { url: string; aeskey?: string }
  mixed?: {
    msg_item: {
      msgtype: 'text' | 'image'
      text?: { content: string }
      image?: { url: string; aeskey?: string }
    }[]
  }
  quote?: {
    msgtype: string
    text?: { content: string }
    voice?: { content: string }
    image?: { url: string; aeskey?: string }
    file?: { url: string; aeskey?: string }
  }
}

export type WeComEventBody = {
  msgid?: string
  aibotid?: string
  chatid?: string
  chattype?: 'single' | 'group'
  from?: { userid?: string }
  msgtype?: string
  event?: {
    eventtype: string
    event?: Record<string, unknown>
    template_card_event?: Record<string, unknown>
    [key: string]: unknown
  }
}

export type WeComStreamReplyBody = {
  msgtype: 'stream'
  stream: { id: string; finish?: boolean; content?: string }
}

export type WeComMarkdownBody = { msgtype: 'markdown'; markdown: { content: string } }
export type WeComMediaReplyBody = {
  msgtype: 'file' | 'image' | 'voice' | 'video'
  file?: { media_id: string }
  image?: { media_id: string }
  voice?: { media_id: string }
  video?: { media_id: string }
}

export type WeComRespondBody = WeComStreamReplyBody | WeComMarkdownBody | WeComMediaReplyBody
export type WeComSendBody = WeComMarkdownBody | WeComMediaReplyBody

export function extractWeComText(body: WeComInboundMessage): string | null {
  if (body.msgtype === 'text') {
    return body.text?.content ?? null
  }
  if (body.msgtype === 'voice') {
    return body.voice?.content ?? null
  }
  if (body.msgtype === 'mixed') {
    const parts = (body.mixed?.msg_item ?? [])
      .map((item) => (item.msgtype === 'text' ? (item.text?.content ?? '') : ''))
      .filter(Boolean)
    return parts.length > 0 ? parts.join('\n') : null
  }
  return null
}
