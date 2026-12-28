import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Image as ImageIcon, ImageOff } from 'lucide-react'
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
  shouldContainCoverThumbnail,
  useNativeChatImageThumbnail
} from './native-chat-image-thumbnail'
import { useOtherImageVersion } from './transcript-image-saved-copy'
import { observeTranscriptVisibility } from './native-chat-image-visibility'
import {
  classifyRemoteImageRefBlock,
  isApprovedRemoteChatImageUrl
} from '../../../../../../shared/native-chat/media/remote-chat-image-url'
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
  useNativeChatStagedUploadState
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
  preview,
  onRemoteImageLoaded,
  swapVersion,
  remoteLoaded = false,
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
  preview?: TilePreview
  onRemoteImageLoaded?: (url: string) => void
  swapVersion?: (block: ImageRef) => void
  remoteLoaded?: boolean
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
            preview={preview}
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
      preview={preview}
      swapVersion={swapVersion}
      className={className}
      imageClassName={imageClassName}
    />
  )
}

/** What to draw instead of the tile, or null. Kept until a preview shows, so scrolling away and back
 *  never swaps it for a tile. */
function useUnavailableFallback(
  unavailable: ReactNode,
  { hasSource, hasPreview, failed }: { hasSource: boolean; hasPreview: boolean; failed: boolean }
): ReactNode {
  const [fellBack, setFellBack] = useState(false)
  const next = !hasPreview && (failed || fellBack)
  if (next !== fellBack) {
    setFellBack(next)
  }
  return !hasPreview && (!hasSource || next) ? unavailable : null
}

function NativeChatImageTileContent({
  block,
  runtimeContext,
  stagedScope,
  onOpen,
  unavailable,
  viewed,
  preview,
  swapVersion,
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
  preview?: TilePreview
  swapVersion?: (block: ImageRef) => void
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
  const [loadedDimensions, setLoadedDimensions] = useState<{
    src: string
    width: number
    height: number
  } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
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
  const failed =
    !useOtherImageVersion(block, effectiveContext, active, read.failed, swapVersion) && read.failed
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
  const originalSrc = thumbnail.previousSrc ? undefined : read.originalSrc
  const renderedSrc =
    thumbnail.src && fallbackToOriginalSrc === displaySrc ? displaySrc : thumbnail.src
  const imageExport = useNativeChatImageExport(renderedSrc, originalSrc)
  const label = nativeChatImageLabel(block)
  const viewImageLabel = t('components.native-chat.composer.viewAttachment', 'View image')
  const unavailableLabel = failed
    ? t('components.native-chat.composer.imageUnavailable', 'Preview unavailable')
    : undefined
  const tooltip = uploadFailed
    ? uploadState.reason
    : uploadProgress !== undefined
      ? `${label} (${uploadProgress}%)`
      : unavailableLabel
        ? `${label} — ${unavailableLabel}`
        : label

  const isCoverTile = /\bobject-cover\b/.test(imageClassName)
  const contain =
    isCoverTile &&
    (thumbnail.contain ||
      (renderedSrc !== undefined &&
        loadedDimensions?.src === renderedSrc &&
        shouldContainCoverThumbnail(
          loadedDimensions.width,
          loadedDimensions.height,
          thumbnailGeometry.targetWidth,
          thumbnailGeometry.targetHeight
        )))
  const resolvedImageClassName = resolveThumbnailImageClassName(imageClassName, contain)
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
  const rejected = thumbnail.blocked || displaySrc === thumbnailErrorSrc
  const verdict = rejected ? null : showPreview ? displaySrc : undefined
  const fallback = useUnavailableFallback(
    viewed ? (
      <div
        className="flex min-w-0 items-center gap-1.5 text-xs text-chat-foreground-faint"
        title={block.path}
      >
        <ImageOff className="size-3.5 shrink-0" />
        <span className="truncate">
          {t('components.native-chat.transcript.viewedFile', 'Viewed {{name}}', { name: label })}
        </span>
        <span className="shrink-0">
          · {t('components.native-chat.composer.imageUnavailable', 'Preview unavailable')}
        </span>
      </div>
    ) : (
      unavailable
    ),
    {
      hasSource: Boolean(source),
      hasPreview: Boolean(showPreview),
      failed: failed || rejected
    }
  )
  useLayoutEffect(() => {
    if (register && key && verdict !== undefined) {
      return register(key, verdict)
    }
    return undefined
  }, [key, register, verdict])

  if (fallback) {
    return (
      <div ref={ref} className={cn('min-w-0 max-w-full', viewed && 'basis-full')}>
        {fallback}
      </div>
    )
  }
  if (!source) {
    return (
      <div ref={ref} className="min-w-0">
        <ImageLabelChip label={label} />
      </div>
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
  // Offscreen or loading keeps the tile's box so scrolling never rewraps the row.
  if (!showPreview) {
    return (
      <div
        ref={ref}
        className={cn(
          'relative flex shrink-0 flex-col items-center justify-center gap-1 rounded-md border bg-chat-canvas px-1.5 text-xs text-chat-foreground-faint',
          uploadFailed ? 'border-destructive/70' : 'border-border',
          className
        )}
        title={tooltip}
      >
        {failed ? (
          <ImageOff className="size-4 shrink-0" />
        ) : (
          <ImageIcon className="size-4 shrink-0" />
        )}
        <span className="max-w-full truncate">{unavailableLabel ?? label}</span>
        {uploadOverlay}
      </div>
    )
  }
  return (
    <div ref={ref} className={cn('relative shrink-0', className)}>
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
            if (isCoverTile && renderedSrc) {
              const { naturalWidth: width, naturalHeight: height } = event.currentTarget
              if (width > 0 && height > 0) {
                setLoadedDimensions((prev) =>
                  prev && prev.src === renderedSrc && prev.width === width && prev.height === height
                    ? prev
                    : { src: renderedSrc, width, height }
                )
              }
            }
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
      {viewed ? (
        <div className="mt-1 truncate text-xs text-chat-foreground-faint" title={label}>
          {label}
        </div>
      ) : null}
      {uploadOverlay}
    </div>
  )
}
