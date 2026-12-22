import type { NativeChatTranscriptSlot } from '../../../conversation/slots/native-chat-transcript-slots'
import {
  nativeChatMarkdownImageSources,
  nativeChatVisualMarkdownImageSources
} from '../../../markdown/native-chat-markdown-image-sources'
import { deriveNativeChatRowContent } from '../../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import {
  classifyRemoteChatImageUrl,
  isApprovedRemoteChatImageUrl
} from '../../../../../../../shared/native-chat/media/remote-chat-image-url'
import {
  createNativeChatFileHref,
  routeNativeChatHref
} from '../../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { isGitHubUserAttachmentUrl } from '@/components/comment-markdown/comment-markdown-github-attachment-media'
import { basename } from '@/lib/path'
import { translate } from '@/i18n/i18n'
import { transcriptImageTiles } from '../transcript-image-source'
import { galleryAttachment } from './native-chat-gallery-attachment'
import {
  nativeChatGalleryMessageId,
  type NativeChatGalleryImage
} from './native-chat-image-gallery-context'
import type { NativeChatMarkdownImageOwner } from '../native-chat-markdown-image-owner'
import type { NativeChatGalleryEntry } from './native-chat-image-gallery-capture'

export function galleryMarkdownImage(
  src: string,
  owner: NativeChatMarkdownImageOwner
): NativeChatGalleryImage | null {
  const remote = classifyRemoteChatImageUrl(src)
  if (remote) {
    if (
      remote.kind !== 'https' ||
      !isApprovedRemoteChatImageUrl(remote.url) ||
      isGitHubUserAttachmentUrl(src)
    ) {
      return null
    }
    const title = basename(new URL(remote.url).pathname) || remote.displayHost
    return {
      title,
      source: { kind: 'url', url: remote.url },
      actions: { href: remote.url, isFile: false }
    }
  }
  if (/^(?:data|blob):/i.test(src)) {
    return {
      title: translate('auto.components.sidebar.MarkdownImageLightbox.image', 'Image'),
      source: { kind: 'url', url: src }
    }
  }
  const route = routeNativeChatHref(src)
  if (route.kind !== 'file' || !owner.runtimeContext?.worktreePath || !owner.fileLinkContext) {
    return null
  }
  const title = basename(route.pathText)
  return {
    title,
    label: title,
    source: { kind: 'markdown', href: createNativeChatFileHref(route.pathText, 'literal') }
  }
}

const IMAGE_MARKUP = /!\[|<img\b/i

export function hasOtherImageCandidates(
  slots: readonly NativeChatTranscriptSlot[],
  messageId?: string
): boolean {
  return slots.some(
    (slot) =>
      slot.kind === 'message' &&
      slot.drawsMessage &&
      slot.message.id !== messageId &&
      slot.message.blocks.some(
        (block) =>
          block.type === 'image-ref' || (block.type === 'text' && IMAGE_MARKUP.test(block.text))
      )
  )
}

function historyImages(
  slot: NativeChatTranscriptSlot,
  owner: NativeChatMarkdownImageOwner,
  visuals: boolean
): NativeChatGalleryImage[] {
  if (
    slot.kind !== 'message' ||
    !slot.drawsMessage ||
    slot.folded ||
    slot.receipt ||
    slot.workRun
  ) {
    return []
  }
  const { message } = slot
  if (
    (message.role !== 'user' && message.role !== 'assistant') ||
    !nativeChatGalleryMessageId(message, slot.activeTurnIsWorking)
  ) {
    return []
  }
  const content = deriveNativeChatRowContent(message.blocks)
  const images: NativeChatGalleryImage[] = []
  if (content.hasImages) {
    const blocks = content.prose.filter((block) => block.type === 'image-ref')
    for (const { block, eligible } of transcriptImageTiles(blocks, () => owner.runtimeContext)) {
      const image = eligible && galleryAttachment(block, owner.runtimeContext)
      if (image) {
        images.push(image)
      }
    }
  }
  if (content.hasText && IMAGE_MARKUP.test(content.markdown)) {
    const sources = visuals ? nativeChatVisualMarkdownImageSources : nativeChatMarkdownImageSources
    let parsed: readonly string[]
    try {
      parsed = sources(message)
    } catch {
      // An unparseable reply must not strand navigation through the rest of the chat.
      return images
    }
    for (const src of parsed) {
      const image = galleryMarkdownImage(src, owner)
      if (image) {
        images.push(image)
      }
    }
  }
  return images
}

export type GalleryHistory = {
  slots: readonly NativeChatTranscriptSlot[]
  owner: NativeChatMarkdownImageOwner
  visuals: boolean
  loaded: ReadonlySet<string>
}

// Keep mounted occurrences intact for focus, validation and annotation. Never read bytes while indexing.
export async function collectGalleryHistory(
  { slots, owner, visuals, loaded }: GalleryHistory,
  mounted: readonly NativeChatGalleryEntry[],
  signal: AbortSignal
): Promise<NativeChatGalleryEntry[]> {
  const groups = Map.groupBy(mounted, (entry) => entry.messageId)
  const entries: NativeChatGalleryEntry[] = []
  let start = performance.now()
  for (const slot of slots) {
    if (slot.kind !== 'message' || !loaded.has(slot.message.id)) {
      continue
    }
    const messageId = slot.message.id
    const group = groups.get(messageId)
    if (group) {
      entries.push(...group)
    } else {
      for (const [at, image] of historyImages(slot, owner, visuals).entries()) {
        entries.push({ key: JSON.stringify([messageId, at]), messageId, image })
      }
    }
    if (performance.now() - start >= 8) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (signal.aborted) {
        return []
      }
      start = performance.now()
    }
  }
  return entries
}
