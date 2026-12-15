// Which items of an inbound Weixin message carry a file, read without trusting the wire's shape.
import {
  WEIXIN_ITEM_FILE,
  WEIXIN_ITEM_IMAGE,
  WEIXIN_ITEM_VIDEO,
  WEIXIN_ITEM_VOICE,
  type WeixinMessage,
  type WeixinMessageItem
} from './weixin-api-types'

export type WeixinMediaKind = 'image' | 'voice' | 'file' | 'video'
export type WeixinInboundMedia = { kind: WeixinMediaKind; index: number; item: WeixinMessageItem }

export type WeixinMediaScan = {
  items: WeixinInboundMedia[]
  /** Items whose shape this connector cannot read at all; counted, never guessed at. */
  rejected: number
}

const CONTENT_FIELDS = {
  image: 'image_item',
  voice: 'voice_item',
  file: 'file_item',
  video: 'video_item'
} as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mediaKindOf(type: number): WeixinMediaKind | null {
  if (type === WEIXIN_ITEM_IMAGE) {
    return 'image'
  }
  if (type === WEIXIN_ITEM_VOICE) {
    return 'voice'
  }
  if (type === WEIXIN_ITEM_FILE) {
    return 'file'
  }
  return type === WEIXIN_ITEM_VIDEO ? 'video' : null
}

/** One item's kind, `null` when it carries no file, or `rejected` when its shape is not readable. */
function readableKind(entry: unknown): WeixinMediaKind | 'rejected' | null {
  if (!isRecord(entry) || typeof entry.type !== 'number') {
    return 'rejected'
  }
  const kind = mediaKindOf(entry.type)
  if (!kind) {
    return null
  }
  const content = entry[CONTENT_FIELDS[kind]]
  if (content === undefined) {
    return kind
  }
  if (!isRecord(content)) {
    return 'rejected'
  }
  const media = content.media
  return media === undefined || isRecord(media) ? kind : 'rejected'
}

/** Every item of a message that carries a file, in the order WeChat listed it. */
export function scanWeixinMedia(message: WeixinMessage): WeixinMediaScan {
  const listed: unknown = message.item_list
  if (listed === undefined) {
    return { items: [], rejected: 0 }
  }
  if (!Array.isArray(listed)) {
    return { items: [], rejected: 1 }
  }
  const items: WeixinInboundMedia[] = []
  let rejected = 0
  for (const [index, entry] of listed.entries()) {
    const kind = readableKind(entry)
    if (kind === 'rejected') {
      rejected += 1
    } else if (kind) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readableKind proved this entry is an item
      items.push({ kind, index, item: entry as WeixinMessageItem })
    }
  }
  return { items, rejected }
}
