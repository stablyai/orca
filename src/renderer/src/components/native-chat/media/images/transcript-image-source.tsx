import { Image as ImageIcon } from 'lucide-react'
import type { NativeChatViewedImage } from '../../../../../../shared/native-chat/tools/native-chat-tool-viewed-images'
import {
  getLocalImageCacheKey,
  getLocalImageSrcCacheKey,
  useLocalImageSrcResult
} from '../../../editor/document-images/useLocalImageSrc'
import { localImagePathToSrc } from '../../../editor/document-images/local-image-src-path'
import type { RuntimeFileOperationArgs } from '../../../../runtime/files/runtime-file-client-types'
import { chatImageAccess } from '../../../../lib/files/access/local-file-access'
import {
  classifyRemoteImageRefBlock,
  isApprovedRemoteChatImageUrl
} from '../../../../../../shared/native-chat/media/remote-chat-image-url'
import { isNativeChatStagedFileInScope } from '../../drafts/native-chat-draft-attachment-staging'

export type ImageRef = NativeChatViewedImage & {
  /** The file an image stands for while `path` is its saved copy. */
  originalPath?: string
}

// Roles do not prove who chose an auto-loaded path; main must validate local images by real file type.
export const TRANSCRIPT_IMAGE_ACCESS = chatImageAccess()

export const LOCAL_STAGED_IMAGE_CONTEXT: RuntimeFileOperationArgs = {
  target: { kind: 'local' },
  worktreeId: null,
  worktreePath: null
}

export function isStagedTranscriptImage(
  block: ImageRef | undefined,
  stagedPaths: ReadonlySet<string> | string | null | undefined
): boolean {
  if (!stagedPaths || !block?.path || block.url?.trim()) {
    return false
  }
  return typeof stagedPaths === 'string'
    ? isNativeChatStagedFileInScope(stagedPaths, block.path)
    : stagedPaths.has(block.path)
}

export function renderableImageSource(source: string | undefined): boolean {
  return Boolean(source && /^(?:https?|data|blob):/i.test(source))
}

export function transcriptImageTiles(
  images: readonly ImageRef[],
  contextOf: (block: ImageRef) => RuntimeFileOperationArgs | null | undefined,
  loadedRemoteUrls?: ReadonlySet<string>
) {
  const counts = new Map<string, number>()
  return images.map((block) => {
    const remote = classifyRemoteImageRefBlock(block)
    const source = remote ? remote.url : block.url?.trim() || block.path
    const external = renderableImageSource(source)
    const context = contextOf(block)
    const eligible = remote
      ? remote.kind === 'https' &&
        (loadedRemoteUrls?.has(remote.url) || isApprovedRemoteChatImageUrl(remote.url))
      : Boolean(source && (external || context))
    const identity = external
      ? `external\0${source ?? ''}`
      : `${source ?? ''}\0${block.path ?? source ?? ''}\0${
          context === null
            ? 'unresolved'
            : context === undefined
              ? 'pending'
              : getLocalImageCacheKey(source ?? '', context.connectionId, context)
        }`
    const occurrence = counts.get(identity) ?? 0
    counts.set(identity, occurrence + 1)
    return { block, key: `${identity}\0${occurrence}`, eligible }
  })
}

export function transcriptImageLocalRawSrc(block: ImageRef | undefined): string | undefined {
  if (classifyRemoteImageRefBlock(block)) {
    return undefined
  }
  const url = block?.url?.trim() || undefined
  if (url) {
    return renderableImageSource(url) ? undefined : url
  }
  return block?.path ? localImagePathToSrc(block.path) : undefined
}

/** The cache identity of the file an image stands for, unchanged while its saved copy is shown. */
export function transcriptImageOriginalCacheKey(
  block: ImageRef | undefined,
  runtimeContext: RuntimeFileOperationArgs | null | undefined
): string | null {
  const original = block?.originalPath ? { ...block, path: block.originalPath } : block
  return getLocalImageSrcCacheKey(
    transcriptImageLocalRawSrc(original),
    original?.path ?? '',
    runtimeContext?.connectionId,
    runtimeContext,
    TRANSCRIPT_IMAGE_ACCESS
  )
}

/** One image's bytes while `active`, read from its owner (a URL loads as itself). */
export function useTranscriptImageSrc(
  block: ImageRef | undefined,
  runtimeContext: RuntimeFileOperationArgs | null | undefined,
  active: boolean,
  validatedSrc?: string
): {
  source: string | undefined
  displaySrc: string | undefined
  originalSrc: string | undefined
  external: boolean
  failed: boolean
  cacheKey: string | null
  retry: (() => void) | undefined
} {
  const remote = classifyRemoteImageRefBlock(block)
  const source = remote ? remote.url : block?.url?.trim() || block?.path
  const filePath = block?.path ?? source ?? ''
  const external = renderableImageSource(source)
  const localRawSrc =
    active && !external && runtimeContext != null ? transcriptImageLocalRawSrc(block) : undefined
  const local = useLocalImageSrcResult(
    localRawSrc,
    filePath,
    runtimeContext?.connectionId,
    runtimeContext,
    TRANSCRIPT_IMAGE_ACCESS,
    undefined,
    validatedSrc
  )
  const displaySrc = external && active ? source : local.src
  return {
    source: external || runtimeContext != null ? source : undefined,
    displaySrc,
    originalSrc: external || local.status === 'ready' ? displaySrc : undefined,
    external,
    cacheKey: local.cacheKey,
    retry: local.cacheKey ? local.retry : undefined,
    failed: Boolean(localRawSrc) && local.status === 'failed'
  }
}

export function ImageLabelChip({
  label,
  title = label,
  inline = false
}: {
  label: string
  title?: string
  inline?: boolean
}): React.JSX.Element {
  const Tag = inline ? 'span' : 'div'
  return (
    <Tag
      className={
        inline
          ? 'inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-chat-canvas px-2 py-1 text-xs text-chat-foreground-faint'
          : 'flex max-w-full items-center gap-1.5 rounded-md border border-border bg-chat-canvas px-2 py-1 text-xs text-chat-foreground-faint'
      }
      title={title}
    >
      <ImageIcon className="size-3.5 shrink-0" />
      <span className="truncate">{label}</span>
    </Tag>
  )
}
