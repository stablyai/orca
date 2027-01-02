import {
  isWindowsAbsolutePathLike,
  relativePathInsideRoot,
  resolveRuntimePath
} from '#shared/file-access/cross-platform-path'
import { fileLinkPathEnd } from '#shared/file-links/file-link-location'
import { translate } from '../../i18n/mobile-i18n'
import { routeMarkdownHref } from '../../components/markdown/links/markdown-href-routing'
import type { MobileFileMedia } from '../media/mobile-file-media'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { loadMobileFilePreview } from '../preview/mobile-file-preview-request'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { svgMarkupDataUri } from '#shared/file-preview/svg-document'
import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

// The shell refuses network requests, so the host fetches remote images and returns their bytes.
export const remoteImageRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'linkPreview.image-or-skip',
    method: 'linkPreview.image',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'link-preview-image',
      z.object({ dataUri: z.string().startsWith('data:image/').nullable() })
    )
  })
)

// Absolute paths leave the workspace; an external-file tab's document has no workspace images.
function isOutsideWorkspace(path: string): boolean {
  return (
    /^file:/i.test(path) ||
    /^[\\/]/.test(path) ||
    isWindowsAbsolutePathLike(path) ||
    path.includes('\0')
  )
}

export function markdownImageLocalPath(href: string): string {
  const local = href.trim()
  return local.startsWith('#') ? '' : local.slice(0, fileLinkPathEnd(local)).trimEnd()
}

export type MarkdownPreviewImageSource =
  | { kind: 'uri'; uri: string }
  | { kind: 'media'; media: MobileFileMedia }

export async function loadMarkdownPreviewImage(
  client: MobileFilePreviewRpcSender | null,
  worktreeId: string,
  documentPath: string,
  href: string
): Promise<string> {
  const source = await loadMarkdownPreviewImageSource(client, worktreeId, documentPath, href)
  if (source.kind === 'uri') {
    return source.uri
  }
  throw new Error(
    translate('files.markdownPreviewImage.tooLarge', 'Image is too large to preview inline')
  )
}

export async function loadMarkdownPreviewImageSource(
  client: MobileFilePreviewRpcSender | null,
  worktreeId: string,
  documentPath: string,
  href: string
): Promise<MarkdownPreviewImageSource> {
  if (/^https?:\/\//i.test(href)) {
    if (!client) {
      throw new Error(translate('common.waitingForHost', 'Waiting for your computer…'))
    }
    const result = remoteImageRead.interpret(await remoteImageRead.request(client, { url: href }))
    if (result.accepted && result.value.dataUri) {
      return { kind: 'uri', uri: result.value.dataUri }
    }
    throw new Error(translate('files.markdownPreviewImage.loadFailed', 'Unable to load image'))
  }
  // Ignore #L1 on images, but preserve internal file links that start with #.
  const local = href.trim()
  const sourcePath = local.startsWith('#') ? local : markdownImageLocalPath(local)
  // Escape stray percent signs so the router can still decode %23 and other escapes together.
  const encoded = sourcePath.startsWith('#')
    ? sourcePath
    : sourcePath.replace(/%(?![\da-f]{2})/gi, '%25')
  const link = routeMarkdownHref(encoded)
  if (link.kind !== 'file') {
    throw new Error('Unsupported image location')
  }
  // Invalid UTF-8 leaves the URL untouched. Avoid decoding a valid %2523 twice.
  const path = link.pathText === encoded ? sourcePath.replaceAll('%23', '#') : link.pathText
  // GitHub reads a path such as /assets/logo.png from the repository root, not the disk root.
  // A file: or sandbox: URL also routes to such a path, but names the disk root.
  const fromRoot = href.startsWith('/') && /^\/(?![\\/])/.test(path)
  const target = fromRoot ? `.${path}` : path
  if (isOutsideWorkspace(target) || isOutsideWorkspace(documentPath)) {
    throw new Error('Image must be inside this workspace')
  }
  const source = documentPath.replaceAll('\\', '/')
  const directory = fromRoot ? '' : source.slice(0, source.lastIndexOf('/') + 1)
  const relativePath = relativePathInsideRoot(
    '/workspace',
    resolveRuntimePath(`/workspace/${directory}`, target)
  )
  const artifactKind = relativePath ? classifyMobileArtifact(relativePath) : null
  if (!relativePath || (artifactKind !== 'image' && artifactKind !== 'vector')) {
    throw new Error('Unsupported image location')
  }
  if (!client) {
    throw new Error(translate('common.waitingForHost', 'Waiting for your computer…'))
  }
  const result = await loadMobileFilePreview(client, worktreeId, relativePath)
  if (result.status === 'ready' && result.kind === 'image') {
    return { kind: 'uri', uri: result.dataUri }
  }
  if (result.status === 'ready' && result.kind === 'svg' && !result.truncated) {
    return { kind: 'uri', uri: svgMarkupDataUri(result.content) }
  }
  if (result.status === 'ready' && result.kind === 'media') {
    // Keep oversized images out of inline memory; callers load them in chunks on user tap.
    return { kind: 'media', media: result.media }
  }
  throw new Error(
    'message' in result
      ? result.message
      : translate('files.markdownPreviewImage.loadFailed', 'Unable to load image')
  )
}
