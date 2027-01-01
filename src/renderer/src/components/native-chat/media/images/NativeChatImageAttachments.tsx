import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { cn } from '../../../../lib/class-names'
import { getRuntimeEnvironmentRegistration } from '../../../../runtime/rpc/environment-revisions/runtime-environment-revision'
import { resolveImageAbsolutePath } from '../../../editor/markdown/link-routing/markdown-preview-links'
import { isCommittedAgentSessionAttachmentPath } from '#shared/agent-session/agent-session-attachments'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useTranslate } from '../../../../i18n/use-translate'
import { basename } from '../../../../lib/path'
import type { NativeChatBlock } from '#shared/native-chat/native-chat-types'
import { nativeChatCapturedImageIndex } from './native-chat-captured-image'
import { NativeChatMediaViewer } from '../notes/NativeChatMediaViewer'
import { nominateNativeChatMediaViewerTile } from '../notes/use-native-chat-media-viewer-focus'
import {
  nativeChatSentNotesNumberMax,
  type NativeChatNotesSource
} from '../notes/native-chat-media-notes'
import type { RuntimeFileOperationArgs } from '../../../../runtime/files/runtime-file-client-types'
import { copyableNativeChatImageSrc, keepPreviewOpenForChatMenu } from './native-chat-image-copy'
import { isNativeChatPastedImagePath } from '#shared/native-chat/attachments/native-chat-image-label'
import { nativeChatImageLabel } from './native-chat-image-label'
import {
  NativeChatGalleryMessageContext,
  useNativeChatGalleryRecord,
  type NativeChatGalleryImage
} from './gallery/native-chat-image-gallery-context'
import { classifyRemoteImageRefBlock } from '#shared/native-chat/media/remote-chat-image-url'
import {
  useIsNativeChatStagedFileInScope,
  useNativeChatStagedScopePaths
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { useNativeChatImagePreviews } from './native-chat-image-original'
import { NativeChatImageTile } from './NativeChatImageTile'
import { useMovedChatImageFiles } from './use-moved-chat-image-files'
import { NativeChatStartHostToLoad } from '../../host-access/NativeChatStartHostToLoad'
import { useReadableTranscriptImages, useOtherImageVersion } from './transcript-image-saved-copy'
import {
  ImageLabelChip,
  isStagedTranscriptImage,
  LOCAL_STAGED_IMAGE_CONTEXT,
  renderableImageSource,
  TRANSCRIPT_IMAGE_ACCESS,
  transcriptImageTiles,
  transcriptImageLocalRawSrc,
  transcriptImageOriginalCacheKey,
  useTranscriptImageSrc,
  type ImageRef
} from './transcript-image-source'

export { NativeChatImageTile }

const NO_OPENER: React.RefObject<Element | null> = { current: null }

/** The media notes are drawn on, read through the same connection as its tile. */
function notesSource(
  block: ImageRef | undefined,
  runtimeContext: RuntimeFileOperationArgs | null | undefined
): NativeChatNotesSource {
  const connectionId = runtimeContext?.connectionId
  const remote = classifyRemoteImageRefBlock(block)
  const url = remote ? remote.url : block?.url
  return {
    ...(block?.path && !remote
      ? { path: block.path, ...(connectionId ? { connectionId } : {}) }
      : {}),
    ...(url ? { url } : {})
  }
}

/** The pan-and-zoom viewer over a message's images: previous and next step through them. */
export function NativeChatImageViewer({
  blocks,
  index,
  validatedSrc,
  onImageRejected,
  onIndexChange,
  swapVersion,
  runtimeContext,
  stagedScope,
  opener,
  notesOffset = 0,
  startAnnotating = false
}: {
  blocks: readonly ImageRef[]
  /** The image shown; null when closed. */
  index: number | null
  validatedSrc?: string
  onImageRejected?: () => void
  onIndexChange: (index: number | null) => void
  swapVersion?: (block: ImageRef) => void
  runtimeContext: RuntimeFileOperationArgs | null | undefined
  stagedScope?: string | null
  /** An element inside the chat, used to find its message box for notes; without one, view only. */
  opener?: React.RefObject<Element | null>
  /** Marks already drawn into these images when they are sent marked copies; new ones follow. */
  notesOffset?: number
  /** Opens ready to place notes, as Annotate in the chat's image set asks. */
  startAnnotating?: boolean
}): React.JSX.Element {
  const block = index === null ? undefined : blocks[index]
  const sessionId = useNativeChatVisualOwner()?.sessionId
  const inStagedScope = useIsNativeChatStagedFileInScope(
    block?.path ? stagedScope : null,
    block?.path ?? ''
  )
  const stagedNow = Boolean(block?.path && !block.url?.trim()) && inStagedScope
  const [wasStagedPath, setWasStagedPath] = useState<string | null>(null)
  if (stagedNow && block?.path && wasStagedPath !== block.path) {
    setWasStagedPath(block.path)
  } else if (block === undefined && wasStagedPath !== null) {
    setWasStagedPath(null)
  }
  const stagedExpired = Boolean(block?.path && wasStagedPath === block.path && !stagedNow)
  useEffect(() => {
    if (stagedExpired) {
      onIndexChange(null)
    }
  }, [stagedExpired, onIndexChange])
  const effectiveContext = stagedNow
    ? LOCAL_STAGED_IMAGE_CONTEXT
    : stagedExpired
      ? null
      : runtimeContext
  const active = block !== undefined && !stagedExpired
  const read = useTranscriptImageSrc(block, effectiveContext, active, validatedSrc)
  const failed =
    !useOtherImageVersion(block, effectiveContext, active, read.failed, swapVersion) && read.failed
  const label = block ? nativeChatImageLabel(block) : ''
  const step = (by: number) => {
    if (index === null || blocks.length < 2) {
      return undefined
    }
    const to = index + by
    return to < 0 || to >= blocks.length ? null : () => onIndexChange(to)
  }
  return (
    <NativeChatMediaViewer
      open={block !== undefined}
      onOpenChange={(open) => !open && onIndexChange(null)}
      src={read.originalSrc ?? null}
      validatedSrc={validatedSrc}
      refreshingSrc={read.originalSrc ? undefined : read.displaySrc}
      validatedPreviewSrc={read.displaySrc === validatedSrc ? validatedSrc : undefined}
      imageKey={
        read.cacheKey
          ? JSON.stringify([
              sessionId,
              stagedScope,
              transcriptImageOriginalCacheKey(block, effectiveContext) ?? read.cacheKey
            ])
          : read.source
      }
      imageFailed={failed}
      onRetryImage={read.retry}
      onImageRejected={failed && read.retry ? undefined : onImageRejected}
      title={label}
      source={notesSource(block, effectiveContext)}
      opener={opener ?? NO_OPENER}
      // Web images would need a cross-origin read to draw, so they are view-only.
      annotatable={opener !== undefined && !read.external && !stagedNow}
      annotateHidden={stagedNow}
      offset={notesOffset}
      startAnnotating={startAnnotating}
      onPrevious={step(-1)}
      onNext={step(1)}
      position={index === null ? undefined : { index, count: blocks.length }}
      onInteractOutside={keepPreviewOpenForChatMenu}
      copySrc={copyableNativeChatImageSrc(read.originalSrc)}
      fallback={<ImageLabelChip label={label} />}
    />
  )
}

/** An attachment the gallery can show again later, read the same way its tile reads it. */
function galleryAttachment(
  block: ImageRef,
  runtimeContext: RuntimeFileOperationArgs | null | undefined
): NativeChatGalleryImage | null {
  const source = block.url?.trim() || block.path
  const label = nativeChatImageLabel(block)
  if (!source) {
    return null
  }
  const remote = classifyRemoteImageRefBlock(block)
  if (remote) {
    return { title: label, label, source: { kind: 'url', url: remote.url } }
  }
  if (renderableImageSource(source)) {
    return { title: label, label, source: { kind: 'url', url: source } }
  }
  const rawSrc = transcriptImageLocalRawSrc(block)
  return runtimeContext && rawSrc
    ? {
        title: label,
        label,
        source: {
          kind: 'local',
          rawSrc,
          filePath: block.path ?? source,
          connectionId: runtimeContext.connectionId,
          runtimeContext,
          access: TRANSCRIPT_IMAGE_ACCESS
        }
      }
    : null
}

/** Whether the path the tile reads, after URL parsing drops any query or fragment, is a stored chat file. */
function readsFromChatStore(block: ImageRef): boolean {
  if (block.url?.trim() || !block.path) {
    return false
  }
  const read = resolveImageAbsolutePath(transcriptImageLocalRawSrc(block), block.path)
  return read !== null && isCommittedAgentSessionAttachmentPath(read)
}

/** A sent image is stored with its chat, so when the chat's workspace does not resolve, a chat on
 *  another computer reads its stored images from that computer. Every other image keeps `runtimeContext`. */
function useStoredImageContexts(
  images: readonly ImageRef[],
  runtimeContext: RuntimeFileOperationArgs | null | undefined,
  stagedScope?: string | null
): (block: ImageRef | undefined) => RuntimeFileOperationArgs | null | undefined {
  const stagedPaths = useNativeChatStagedScopePaths(stagedScope)
  const target = useNativeChatVisualOwner()?.target
  const environmentId =
    runtimeContext === null && target?.kind === 'environment' ? target.environmentId : null
  // The revision the resolved context will carry, so a workspace row arriving later keeps each image's
  // cache key: a paired server's pairing, none for a shared agent's host.
  const revision =
    environmentId === null ? undefined : getRuntimeEnvironmentRegistration(environmentId)?.revision
  const stored = useMemo<RuntimeFileOperationArgs | null>(
    () =>
      environmentId === null
        ? null
        : {
            target: { kind: 'environment', environmentId },
            worktreeId: null,
            worktreePath: null,
            ...(revision === undefined ? {} : { expectedEnvironmentPairingRevision: revision })
          },
    [environmentId, revision]
  )
  const [seenStaged] = useState(() => new Set<string>())
  for (const block of images) {
    if (isStagedTranscriptImage(block, stagedPaths) && block.path) {
      seenStaged.add(block.path)
    }
  }
  const storedImages = stored ? new Set(images.filter(readsFromChatStore)) : null
  return (block) => {
    if (isStagedTranscriptImage(block, stagedPaths)) {
      return LOCAL_STAGED_IMAGE_CONTEXT
    }
    if (stagedScope && block?.path && !block.url?.trim() && seenStaged.has(block.path)) {
      return null
    }
    if (stored && block && storedImages?.has(block)) {
      return stored
    }
    return runtimeContext
  }
}

export function NativeChatImageAttachments({
  blocks,
  runtimeContext,
  stagedScope,
  enablePreview: enablePreviewProp,
  viewed,
  renderUnavailable,
  className
}: {
  blocks: NativeChatBlock[]
  runtimeContext?: RuntimeFileOperationArgs | null
  stagedScope?: string | null
  /** Callers without an image owner get label-only chips. */
  enablePreview?: boolean
  viewed?: boolean
  /** Drawn in place of an image that has no preview. */
  renderUnavailable?: (sentPath: string | undefined) => ReactNode
  className?: string
}): React.JSX.Element | null {
  const enablePreview = enablePreviewProp ?? runtimeContext !== undefined
  const t = useTranslate()
  // Opened from the chat's image set by Annotate: the viewer starts ready to place notes.
  const [annotateOnOpen, setAnnotateOnOpen] = useState(false)
  const [loadedRemoteUrls, setLoadedRemoteUrls] = useState<ReadonlySet<string>>(() => new Set())
  const markRemoteLoaded = (url: string): void => {
    setLoadedRemoteUrls((current) => (current.has(url) ? current : new Set([...current, url])))
  }
  // The image set can outlive this row (scrolled out of range): only a mounted row takes Annotate.
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const readable = useReadableTranscriptImages(blocks, runtimeContext)
  const { swapVersion } = readable
  const moved = useMovedChatImageFiles(readable.images, enablePreview && !stagedScope)
  const { images } = moved
  // Same order as `images`, whose paths may be a saved copy's or a moved project's.
  const sentPathAt = (index: number): string | undefined => {
    const sent = readable.images[index]
    return sent?.originalPath ?? sent?.path
  }
  const storedContextOf = useStoredImageContexts(images, runtimeContext, stagedScope)
  const contextOf = (block: ImageRef | undefined): RuntimeFileOperationArgs | null | undefined =>
    block ? moved.contextOf(block, storedContextOf(block)) : storedContextOf(block)
  const tiles = transcriptImageTiles(images, contextOf, loadedRemoteUrls)
  const { candidates, previews, register, selected, setViewing, viewer } =
    useNativeChatImagePreviews(enablePreview ? tiles : [])
  const viewableImages = candidates.map(({ block }) => block)
  if (!selected && annotateOnOpen) {
    setAnnotateOnOpen(false)
  }
  // Annotate from the image set or context menu acts on the row's images as they are when it is pressed.
  const latestAllImages = useRef(images)
  const latestViewableImages = useRef(viewableImages)
  useLayoutEffect(() => {
    latestAllImages.current = images
    latestViewableImages.current = viewableImages
  })
  const group = useRef<HTMLDivElement>(null)
  const galleryMessageId = useContext(NativeChatGalleryMessageContext)
  const stagedPaths = useNativeChatStagedScopePaths(stagedScope)
  const annotateBlock = (block: ImageRef): boolean => {
    const tileAt = nativeChatCapturedImageIndex(latestAllImages.current, block)
    const at = nativeChatCapturedImageIndex(latestViewableImages.current, block)
    if (!mounted.current || at === -1 || tileAt === -1) {
      return false
    }
    setAnnotateOnOpen(true)
    // Esc in the viewer returns to this image's unfiltered tile position.
    nominateNativeChatMediaViewerTile(group.current, tileAt)
    setViewing(tileAt, latestAllImages.current)
    return true
  }
  // A near group contributes its pending siblings too. The gallery inspects each on selection.
  const shown =
    galleryMessageId && candidates.some(({ key }) => previews.get(key))
      ? candidates.flatMap(({ block, key }) => {
          const image = galleryAttachment(block, contextOf(block))
          return image
            ? [{ block, image: { ...image, validatedSrc: previews.get(key) ?? undefined } }]
            : []
        })
      : []
  const gallery = useNativeChatGalleryRecord(
    group,
    galleryMessageId && shown.length > 0
      ? {
          kind: 'group',
          messageId: galleryMessageId,
          blocks: shown.map(({ block }) => block),
          images: shown.map(({ image }) => image),
          annotate: annotateBlock
        }
      : null
  )
  if (images.length === 0) {
    return null
  }
  if (!enablePreview) {
    return (
      <div className={cn('mb-2 flex flex-wrap gap-1.5', className)}>
        {tiles.map(({ block: image, key }) => {
          const label =
            image.alt ??
            image.path ??
            image.url ??
            t('components.native-chat.transcript.imageFallback', 'Image')
          const name =
            image.path && isNativeChatPastedImagePath(image.path)
              ? t('components.native-chat.composer.pastedImageLabel', 'Pasted image')
              : image.path
                ? basename(image.path)
                : label
          return <ImageLabelChip key={key} label={name} title={label} />
        })}
      </div>
    )
  }
  return (
    <div
      ref={group}
      data-native-chat-gallery-item={gallery ? '' : undefined}
      className={cn('mb-2 flex flex-wrap gap-1.5', viewed && 'items-start gap-3', className)}
    >
      {tiles.map(({ block: image, key, eligible }, index) => (
        <NativeChatImageTile
          key={key}
          viewed={viewed}
          className={viewed ? 'mb-5 h-40 min-w-0 max-w-56 shrink grow basis-40' : undefined}
          imageClassName="size-full object-contain"
          preview={{ key, register }}
          block={image}
          runtimeContext={contextOf(image)}
          unreachable={moved.unreachable}
          remoteLoaded={eligible}
          onRemoteImageLoaded={markRemoteLoaded}
          swapVersion={swapVersion}
          // Web images and still-uploading staged images stay view-only, as in the viewer.
          annotate={
            image.path && !image.url?.trim() && !isStagedTranscriptImage(image, stagedPaths)
              ? () => annotateBlock(image)
              : undefined
          }
          unavailable={renderUnavailable?.(sentPathAt(index))}
          onOpen={() => {
            if (!(group.current && gallery?.tryOpen(group.current, image))) {
              setViewing(index)
            }
          }}
        />
      ))}
      {moved.hold && images.some(moved.waits) ? (
        <NativeChatStartHostToLoad hold={moved.hold} />
      ) : null}
      <NativeChatImageViewer
        {...viewer}
        swapVersion={swapVersion}
        runtimeContext={contextOf(selected?.block)}
        stagedScope={stagedScope}
        opener={group}
        startAnnotating={annotateOnOpen}
        notesOffset={nativeChatSentNotesNumberMax(
          blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
        )}
      />
    </div>
  )
}
