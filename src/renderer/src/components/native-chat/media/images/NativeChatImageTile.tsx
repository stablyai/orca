import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import { useNativeChatImageExport } from './native-chat-image-drag'
import { cn } from '../../../../lib/class-names'
import { useTranslate } from '../../../../i18n/use-translate'
import { useNativeChatPaneVisible } from '../../pane/ownership/native-chat-pane-lifetime'
import type { RuntimeFileOperationArgs } from '../../../../runtime/files/runtime-file-client-types'
import type { TilePreview } from './native-chat-image-original'
import { nativeChatImageLabel } from './native-chat-image-label'
import {
  resolveNativeChatTileGeometry,
  resolveThumbnailImageClassName,
  useContainCoverImage,
  useNativeChatImageThumbnail
} from './native-chat-image-thumbnail'
import { useOtherImageVersion } from './transcript-image-saved-copy'
import { observeTranscriptVisibility } from './native-chat-image-visibility'
import {
  classifyRemoteImageRefBlock,
  isApprovedRemoteChatImageUrl
} from '#shared/native-chat/media/remote-chat-image-url'
import { NativeChatRemoteImageGate } from './NativeChatRemoteImageGate'
import {
  ImageLabelChip,
  LOCAL_STAGED_IMAGE_CONTEXT,
  useTranscriptImageSrc,
  type ImageRef
} from './transcript-image-source'
import {
  NativeChatUploadFailedAlert,
  NativeChatUploadProgressRing
} from '../../files/NativeChatUploadProgressRing'
import { useIsNativeChatStagedFileInScope } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  uploadProgressPercent,
  useNativeChatStagedUploadState,
  type NativeChatStagedUploadState
} from '@/store/native-chat/drafts/native-chat-staged-uploads'

/** A thumbnail that asks to open the viewer; it reads its image only near the viewport. `className`
 *  sizes the tile (80 px squares by default) and `imageClassName` fits the image in it. */
export function NativeChatImageTile({
  block,
  runtimeContext,
  stagedScope,
  onOpen,
  unavailable,
  viewed,
  unreachable,
  preview,
  onRemoteImageLoaded,
  swapVersion,
  remoteLoaded = false,
  inline = false,
  className = 'size-20',
  imageClassName = 'size-full object-cover'
}: {
  block: ImageRef
  runtimeContext: RuntimeFileOperationArgs | null | undefined
  stagedScope?: string | null
  onOpen: () => void
  /** Drawn instead of the tile when the image has no preview. */
  unavailable?: ReactNode
  viewed?: boolean
  /** Whether a missing `runtimeContext` is settled; absent where that is not tracked. */
  unreachable?: boolean
  preview?: TilePreview
  onRemoteImageLoaded?: (url: string) => void
  swapVersion?: (block: ImageRef) => void
  remoteLoaded?: boolean
  /** Render phrasing-safe inline containers so tiles can sit inside Markdown paragraphs and table cells. */
  inline?: boolean
  className?: string
  imageClassName?: string
}): React.JSX.Element | null {
  const remote = classifyRemoteImageRefBlock(block)
  const [localApprovedUrl, setLocalApprovedUrl] = useState<string | null>(null)
  const needsRemoteGate =
    remote !== null &&
    (remote.kind === 'http' ||
      (!remoteLoaded &&
        localApprovedUrl !== remote.url &&
        !isApprovedRemoteChatImageUrl(remote.url)))
  if (needsRemoteGate) {
    return (
      <NativeChatRemoteImageGate
        key={remote.url}
        remote={remote}
        alt={block.alt}
        onLoad={() => {
          setLocalApprovedUrl(remote.url)
          onRemoteImageLoaded?.(remote.url)
        }}
        renderLoaded={() => (
          <NativeChatImageTileContent
            block={block}
            runtimeContext={runtimeContext}
            stagedScope={stagedScope}
            onOpen={onOpen}
            unavailable={unavailable}
            viewed={viewed}
            unreachable={unreachable}
            preview={preview}
            inline={inline}
            className={className}
            imageClassName={imageClassName}
          />
        )}
      />
    )
  }
  return (
    <NativeChatImageTileContent
      block={block}
      runtimeContext={runtimeContext}
      stagedScope={stagedScope}
      onOpen={onOpen}
      unavailable={unavailable}
      viewed={viewed}
      unreachable={unreachable}
      preview={preview}
      swapVersion={swapVersion}
      inline={inline}
      className={className}
      imageClassName={imageClassName}
    />
  )
}

/** Kept until a preview shows, so scrolling away and back never swaps the tile's failure for loading. */
function useStickyFailure(failed: boolean, hasPreview: boolean): boolean {
  const [stuck, setStuck] = useState(false)
  const next = !hasPreview && (failed || stuck)
  if (next !== stuck) {
    setStuck(next)
  }
  return next
}

/** The tile's box without a picture: empty while it loads, a quiet warning once it is gone. */
function NativeChatImageTileFrame({
  label,
  tooltip,
  gone,
  viewed,
  inline = false,
  uploadState
}: {
  label: string
  tooltip: string
  gone: boolean
  viewed?: boolean
  inline?: boolean
  uploadState: NativeChatStagedUploadState | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const unavailable = t('components.native-chat.visualImageUnavailable', 'Image unavailable')
  const loading = t('components.native-chat.media.loadingImage', 'Loading image: {{name}}', {
    name: label
  })
  const Tag = inline ? 'span' : 'div'
  return (
    <Tag
      role={gone ? 'alert' : 'status'}
      aria-label={gone ? `${unavailable}: ${label}` : loading}
      title={tooltip}
      className={cn(
        'flex min-w-0 flex-1 items-center justify-center overflow-hidden rounded-md border bg-muted/60 text-center text-xs text-chat-foreground-faint',
        uploadState?.status === 'failed' ? 'border-destructive/70' : 'border-border'
      )}
    >
      {gone && !uploadState ? (
        <span
          className={
            viewed
              ? 'inline-flex items-center gap-1.5 p-2'
              : 'flex min-w-0 flex-col items-center gap-1 px-1'
          }
        >
          <TriangleAlert className="size-3.5 shrink-0" />
          <span>{unavailable}</span>
        </span>
      ) : null}
    </Tag>
  )
}

function NativeChatImageTileContent({
  block,
  runtimeContext,
  stagedScope,
  onOpen,
  unavailable,
  viewed,
  unreachable,
  preview,
  swapVersion,
  inline = false,
  className = 'size-20',
  imageClassName = 'size-full object-cover'
}: {
  block: ImageRef
  runtimeContext: RuntimeFileOperationArgs | null | undefined
  stagedScope?: string | null
  onOpen: () => void
  /** Drawn instead of the tile when the image has no preview. */
  unavailable?: ReactNode
  viewed?: boolean
  /** Whether a missing `runtimeContext` is settled; absent where that is not tracked. */
  unreachable?: boolean
  preview?: TilePreview
  swapVersion?: (block: ImageRef) => void
  inline?: boolean
  className?: string
  imageClassName?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const paneVisible = useNativeChatPaneVisible()
  const [near, setNear] = useState(false)
  const [thumbnailErrorSrc, setThumbnailErrorSrc] = useState<string | null>(null)
  const [fallbackToOriginalSrc, setFallbackToOriginalSrc] = useState<string | null>(null)
  const [measuredTileSize, setMeasuredTileSize] = useState<{
    width: number
    height: number
  } | null>(null)
  const ref = useRef<HTMLElement>(null)
  const setContainerRef = useCallback((element: HTMLElement | null) => {
    ref.current = element
  }, [])
  if (!paneVisible && near) {
    setNear(false)
  }
  const active = near && paneVisible
  if (!active && thumbnailErrorSrc !== null) {
    setThumbnailErrorSrc(null)
  }
  if (!active && fallbackToOriginalSrc !== null) {
    setFallbackToOriginalSrc(null)
  }
  const inStagedScope = useIsNativeChatStagedFileInScope(stagedScope, block.path ?? '')
  const stagedNow = Boolean(block.path && !block.url?.trim()) && inStagedScope
  const [wasStagedPath, setWasStagedPath] = useState<string | null>(null)
  if (stagedNow && block.path && wasStagedPath !== block.path) {
    setWasStagedPath(block.path)
  }
  const uploadState = useNativeChatStagedUploadState(block.path)
  const uploadProgress = uploadProgressPercent(uploadState)
  const uploadFailed = uploadState?.status === 'failed'
  const effectiveContext = stagedNow
    ? LOCAL_STAGED_IMAGE_CONTEXT
    : block.path && wasStagedPath === block.path
      ? null
      : runtimeContext
  const read = useTranscriptImageSrc(block, effectiveContext, active)
  const { source, cacheKey } = read
  const swapping = useOtherImageVersion(block, effectiveContext, active, read.failed, swapVersion)
  const thumbnailGeometry = resolveNativeChatTileGeometry(
    className,
    imageClassName,
    measuredTileSize
  )
  const thumbnail = useNativeChatImageThumbnail(
    read.displaySrc,
    active && !read.failed,
    thumbnailGeometry,
    cacheKey
  )
  // A retained thumbnail validates only its own original, never the replacement still being checked.
  const displaySrc = thumbnail.previousSrc ?? read.displaySrc
  const rejected = thumbnail.blocked || displaySrc === thumbnailErrorSrc
  const failed = rejected || (read.failed && !swapping)
  const originalSrc = thumbnail.previousSrc ? undefined : read.originalSrc
  const renderedSrc =
    thumbnail.src && fallbackToOriginalSrc === displaySrc ? displaySrc : thumbnail.src
  const imageExport = useNativeChatImageExport(renderedSrc, originalSrc)
  const label = nativeChatImageLabel(block)
  const viewImageLabel = t('components.native-chat.composer.viewAttachment', 'View image')
  const tooltip = uploadFailed
    ? uploadState.reason
    : uploadProgress !== undefined
      ? `${label} (${uploadProgress}%)`
      : label

  const isCoverTile = /\bobject-cover\b/.test(imageClassName)
  const coverFit = useContainCoverImage(
    renderedSrc,
    thumbnail.contain,
    isCoverTile,
    thumbnailGeometry.targetWidth,
    thumbnailGeometry.targetHeight
  )
  const resolvedImageClassName = resolveThumbnailImageClassName(imageClassName, coverFit.contain)
  useEffect(() => {
    const element = paneVisible ? ref.current : null
    if (!element) {
      return
    }
    const stopVisibility = observeTranscriptVisibility(element, setNear)
    // Only cover tiles have CSS-defined boxes to measure; contain tiles use fixed DPR bounds to avoid oscillation.
    if (!isCoverTile || typeof ResizeObserver === 'undefined') {
      return stopVisibility
    }
    const measure = (): void => {
      const rect = element.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        const width = Math.round(rect.width)
        const height = Math.round(rect.height)
        setMeasuredTileSize((prev) =>
          prev && prev.width === width && prev.height === height ? prev : { width, height }
        )
      }
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      stopVisibility()
      observer.disconnect()
    }
  }, [isCoverTile, paneVisible])

  const showPreview = source && active && renderedSrc && displaySrc !== thumbnailErrorSrc
  const { register, key } = preview ?? {}
  // A failed read may just be cache pressure. The viewer gets its own attempt when selected.
  const verdict = rejected ? null : showPreview ? displaySrc : undefined
  const failedForGood = useStickyFailure(failed, Boolean(showPreview))
  // Not sticky: a place found later loads again.
  const gone = failedForGood || (!source && (unreachable || !(block.url?.trim() || block.path)))
  useLayoutEffect(() => {
    if (register && key && verdict !== undefined) {
      return register(key, verdict)
    }
    return undefined
  }, [key, register, verdict])

  // Where nobody tracks whether the place is still loading, the picture shows its name.
  const instead =
    unavailable ??
    (!source && unreachable === undefined ? <ImageLabelChip label={label} inline={inline} /> : null)
  const Container = inline ? 'span' : 'div'
  if (instead && !showPreview && (gone || !source)) {
    return (
      <Container ref={setContainerRef} className="min-w-0 max-w-full">
        {instead}
      </Container>
    )
  }
  const uploadOverlay = uploadFailed ? (
    <NativeChatUploadFailedAlert className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
  ) : (
    <NativeChatUploadProgressRing
      state={uploadState}
      label={label}
      className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
    />
  )
  const caption = viewed ? (
    <div
      className="absolute inset-x-0 top-full mt-1 truncate text-xs text-chat-foreground-faint"
      title={label}
    >
      {label}
    </div>
  ) : null
  // Loading, offscreen and unavailable keep the loaded tile's box, so nothing around it moves.
  if (!showPreview) {
    return (
      <Container
        ref={setContainerRef}
        className={cn('relative shrink-0', inline ? 'inline-flex align-top' : 'flex', className)}
      >
        <NativeChatImageTileFrame
          label={label}
          tooltip={tooltip}
          gone={gone}
          viewed={viewed}
          inline={inline}
          uploadState={uploadState}
        />
        {caption}
        {uploadOverlay}
      </Container>
    )
  }
  return (
    <Container
      ref={setContainerRef}
      className={cn('relative shrink-0', inline && 'inline-block align-top', className)}
    >
      <button
        type="button"
        aria-label={`${viewImageLabel}: ${label}`}
        title={tooltip}
        {...imageExport.buttonProps}
        onClick={onOpen}
        className={cn(
          'relative flex size-full cursor-zoom-in items-center justify-center overflow-hidden rounded-md border bg-chat-canvas transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          uploadFailed ? 'border-destructive/70' : 'border-border'
        )}
      >
        <img
          src={renderedSrc}
          alt={label}
          decoding="async"
          {...imageExport.imageProps}
          onLoad={(event) => {
            imageExport.imageProps.onLoad(event)
            coverFit.onLoad(event)
          }}
          onError={() => {
            if (displaySrc && renderedSrc !== displaySrc) {
              setFallbackToOriginalSrc(displaySrc)
            } else {
              setThumbnailErrorSrc(displaySrc ?? null)
            }
          }}
          className={cn(
            resolvedImageClassName,
            'transition-opacity duration-200',
            (uploadProgress !== undefined || uploadFailed) && 'opacity-55'
          )}
        />
        {imageExport.dragSource}
      </button>
      {caption}
      {uploadOverlay}
    </Container>
  )
}
