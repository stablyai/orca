// Inbound WeCom image/file/video attachments over the AES-decrypting transport download.
import {
  InboundAttachmentError,
  formatInboundPromptWithAttachments,
  resolveInboundAttachments,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import type { WeComInboundMessage } from './wecom-protocol'
import type { WeComTransport } from './wecom-transport'

export type WeComMediaResult = {
  text: string
  images: string[]
  hasAttachments: boolean
  notice: string | null
}

type DownloadRef = {
  url: string
  aesKey: string
  kind: InboundAttachmentItem['kind']
  name: string
}

export function listWeComMediaRefs(body: WeComInboundMessage): DownloadRef[] {
  const refs: DownloadRef[] = []
  if (body.msgtype === 'image' && body.image?.url) {
    refs.push({
      url: body.image.url,
      aesKey: body.image.aeskey ?? '',
      kind: 'image',
      name: `image-${body.msgid}.jpg`
    })
  } else if (body.msgtype === 'file' && body.file?.url) {
    refs.push({
      url: body.file.url,
      aesKey: body.file.aeskey ?? '',
      kind: 'file',
      name: `file-${body.msgid}`
    })
  } else if (body.msgtype === 'video' && body.video?.url) {
    refs.push({
      url: body.video.url,
      aesKey: body.video.aeskey ?? '',
      kind: 'video',
      name: `video-${body.msgid}.mp4`
    })
  }
  if (body.msgtype === 'mixed') {
    for (const [index, item] of (body.mixed?.msg_item ?? []).entries()) {
      if (item.msgtype === 'image' && item.image?.url) {
        refs.push({
          url: item.image.url,
          aesKey: item.image.aeskey ?? '',
          kind: 'image',
          name: `image-${body.msgid}-${index + 1}.jpg`
        })
      }
    }
  }
  return refs
}

export async function prepareWeComInboundMedia(
  transport: WeComTransport,
  body: WeComInboundMessage,
  parts: readonly (string | undefined)[],
  options?: {
    agent?: string
    ensureChat?: () => Promise<unknown> | undefined
    signal?: AbortSignal
  }
): Promise<WeComMediaResult> {
  const refs = listWeComMediaRefs(body)
  if (refs.length === 0) {
    return {
      text: (parts ?? [])
        .filter((p): p is string => Boolean(p))
        .join('\n\n')
        .trim(),
      images: [],
      hasAttachments: false,
      notice: null
    }
  }
  const keyToRef = new Map<string, DownloadRef>()
  const items: InboundAttachmentItem[] = refs.map((ref, refIndex) => {
    const key = `item-${refIndex}:${ref.url || 'missing'}`
    keyToRef.set(key, ref)
    return {
      key,
      name: ref.name,
      kind: ref.kind,
      ...(ref.kind === 'video' ? { mimeType: 'video/mp4' } : {})
    }
  })
  const resolved = await resolveInboundAttachments(
    {
      listAttachments: () => items,
      downloadAttachment: async (item, { maxBytes, signal }) => {
        const ref = keyToRef.get(item.key)
        if (!ref?.url) {
          throw new InboundAttachmentError('failed')
        }
        signal.throwIfAborted()
        try {
          const bytes = await transport.downloadFile(ref.url, ref.aesKey, { signal, maxBytes })
          signal.throwIfAborted()
          if (bytes.byteLength > maxBytes) {
            throw new InboundAttachmentError('too_large', `Exceeds ${maxBytes} bytes`)
          }
          return bytes
        } catch (error) {
          if (signal.aborted) {
            signal.throwIfAborted()
          }
          if (error instanceof InboundAttachmentError) {
            throw error
          }
          if (error instanceof Error && /too large/i.test(error.message)) {
            throw new InboundAttachmentError('too_large', error.message)
          }
          throw new InboundAttachmentError('failed', String(error))
        }
      }
    },
    body,
    options ?? {}
  )
  return {
    text: formatInboundPromptWithAttachments(parts, resolved.promptLines),
    images: resolved.inlineImagePaths,
    hasAttachments: true,
    notice: resolved.notice
  }
}
