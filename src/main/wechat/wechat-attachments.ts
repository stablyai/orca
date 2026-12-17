// The inbound media half of the shared attachment pipeline: one adapter per admitted message,
// listing its media items and downloading each through the bot's iLink client.
import type {
  InboundAttachmentItem,
  PlatformAttachmentAdapter
} from '../external-conversations/connector-inbound-attachments'
import type { WechatApiClient } from './wechat-api-client'
import type { WechatInboundMediaItem } from './wechat-poller'

const KIND_BY_MEDIA: Record<WechatInboundMediaItem['kind'], InboundAttachmentItem['kind']> = {
  image: 'image',
  audio: 'audio',
  file: 'file'
}

export class WechatAttachmentAdapter implements PlatformAttachmentAdapter<void> {
  private readonly media: readonly WechatInboundMediaItem[]

  constructor(
    private readonly client: WechatApiClient,
    media: readonly WechatInboundMediaItem[]
  ) {
    this.media = media
  }

  listAttachments(): InboundAttachmentItem[] {
    return this.media.map((item, index) => ({
      key: String(index),
      name:
        item.name ?? (item.kind === 'image' ? 'image' : item.kind === 'audio' ? 'voice' : 'file'),
      kind: KIND_BY_MEDIA[item.kind]
    }))
  }

  async downloadAttachment(
    item: InboundAttachmentItem,
    opts: { maxBytes: number; signal: AbortSignal }
  ): Promise<Buffer> {
    const entry = this.media[Number(item.key)]
    if (!entry?.media) {
      throw new Error(`wechat media missing for attachment ${item.key}`)
    }
    return this.client.downloadMedia(entry.media, {
      ...(entry.aesKey ? { key: entry.aesKey } : {}),
      signal: opts.signal,
      maxBytes: opts.maxBytes
    })
  }
}
