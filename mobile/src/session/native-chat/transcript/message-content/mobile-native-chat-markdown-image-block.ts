import type { NativeChatImageRefBlock } from '#shared/native-chat/native-chat-types'
import { routeNativeChatHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import { isRuntimePathAbsolute } from '#shared/file-access/cross-platform-path'
import { filePreviewExtension, isRasterImagePath } from '#shared/file-preview/file-preview-kind'
import { isKnownRasterImageMimeType } from '#shared/file-preview/raster-image-preview-limits'
import { isSvgFilePath } from '#shared/file-preview/svg-document'

/** Raster https and data images draw on the phone, and so do absolute paths, SVG included, through the chat's host;
 *  anything else stays a link. The shell's CSP refuses plain http. */
export function mobileNativeChatMarkdownImageBlock(
  href: string,
  alt: string
): NativeChatImageRefBlock | null {
  const label = alt.trim() ? { alt } : {}
  const source = href.trim()
  if (/^data:/i.test(source)) {
    return isKnownRasterImageMimeType(source.slice(5).split(/[;,]/, 1)[0])
      ? { type: 'image-ref', url: source, ...label }
      : null
  }
  const route = routeNativeChatHref(source)
  if (route.kind === 'web') {
    return /^https:/i.test(route.url) && !isSvgFilePath(route.url.split(/[?#]/, 1)[0] ?? '')
      ? { type: 'image-ref', url: route.url, ...label }
      : null
  }
  return route.kind === 'file' &&
    isRuntimePathAbsolute(route.pathText) &&
    (isRasterImagePath(route.pathText) || filePreviewExtension(route.pathText) === '.svg')
    ? { type: 'image-ref', path: route.pathText, ...label }
    : null
}
