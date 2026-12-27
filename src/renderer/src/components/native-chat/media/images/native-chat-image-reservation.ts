import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getLocalImageCacheKey } from '@/components/editor/document-images/useLocalImageSrc'
import { isGitHubUserAttachmentUrl } from '@/components/comment-markdown/comment-markdown-github-attachment-media'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import {
  classifyRemoteChatImageUrl,
  isApprovedRemoteChatImageUrl
} from '../../../../../../shared/native-chat/media/remote-chat-image-url'
import type { NativeChatImageRuntimeContext } from './native-chat-image-runtime-context'

// Natural image sizes by scope, so a remounted image row keeps its final height while it reloads.
export type NativeChatImageDimensions = { w: number; h: number }
export type NativeChatImageReservation = {
  key: string
  dims: NativeChatImageDimensions | undefined
}

const MAX_RESERVATIONS = 512
const MAX_KEY_LENGTH = 1024
const IMAGE_ACCESS = chatImageAccess()
const reservations = new Map<string, NativeChatImageDimensions>()

/** Matches NativeChatMarkdownImage: only web pages give `//` sources a scheme. */
export function normalizeNativeChatImageSrc(src: string, protocol: string): string {
  return src.startsWith('//') && /^https?:$/.test(protocol) ? `${protocol}${src}` : src
}

export function nativeChatImageReservationKey({
  rawSrc,
  sessionId,
  runtimeContext,
  pathBase,
  protocol = window.location.protocol
}: {
  rawSrc: string | undefined
  sessionId: string | null | undefined
  runtimeContext: NativeChatImageRuntimeContext
  pathBase: string
  protocol?: string
}): string | null {
  if (
    !rawSrc ||
    rawSrc.length > MAX_KEY_LENGTH ||
    !runtimeContext ||
    /^(?:data|blob):/i.test(rawSrc.trim())
  ) {
    return null
  }
  if (isGitHubUserAttachmentUrl(rawSrc)) {
    return null
  }
  const src = normalizeNativeChatImageSrc(rawSrc, protocol)
  const route = routeNativeChatHref(src)
  const relative = route.kind === 'file' && !/^(?:[\\/]|[A-Za-z]:[\\/])/.test(route.pathText)
  const key = [
    sessionId ?? '',
    getLocalImageCacheKey(src, runtimeContext.connectionId, runtimeContext, IMAGE_ACCESS),
    relative ? pathBase : '',
    src
  ].join('\0')
  return key.length > MAX_KEY_LENGTH ? null : key
}

/** Remote images reserve only once approved, so the approval chip never sits in a tall box. */
export function nativeChatImageReservable(src: string | undefined): boolean {
  const remote = classifyRemoteChatImageUrl(src)
  return remote === null || (remote.kind === 'https' && isApprovedRemoteChatImageUrl(remote.url))
}

export function readImageReservation(key: string): NativeChatImageDimensions | undefined {
  return reservations.get(key)
}

/** Each successful load refreshes recency, so eviction drops the least recently shown image. */
export function rememberImageReservation(key: string, w: number, h: number): void {
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    setWithLRU(reservations, key, { w, h }, MAX_RESERVATIONS)
  }
}

export function forgetImageReservation(key: string): void {
  reservations.delete(key)
}

/** Shared by the image and its spacer, so both get the same size. */
export function useNativeChatMarkdownImageSize(): string {
  const size = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatAppearance?.imagePreviewSize
  )
  if (size === 'medium') {
    return 'max-h-40 max-w-[min(100%,15rem)] object-contain'
  }
  if (size === 'large') {
    return 'max-h-80 max-w-[min(100%,30rem)] object-contain'
  }
  // The original Markdown layout is already uncropped.
  return 'max-h-96 max-w-full object-contain'
}
