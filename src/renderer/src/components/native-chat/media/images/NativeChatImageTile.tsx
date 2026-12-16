import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Image as ImageIcon } from 'lucide-react'
import { sanitizeAgentSessionAttachmentName } from '../../../../../../shared/agent-session/agent-session-attachments'
import { readBrowserAttachmentFile } from '../../../../lib/files/drop/browser-attachment-files'
import { cn } from '../../../../lib/class-names'
import { useTranslate } from '../../../../i18n/use-translate'
import { useNativeChatPaneVisible } from '../../pane/ownership/native-chat-pane-lifetime'
import type { RuntimeFileOperationArgs } from '../../../../runtime/files/runtime-file-client-types'
import { copyableNativeChatImageSrc } from './native-chat-image-copy'
import type { TilePreview } from './native-chat-image-original'
import { nativeChatImageLabel } from './native-chat-image-label'
import {
  resolveNativeChatTileGeometry,
  useNativeChatImageThumbnail
} from './native-chat-image-thumbnail'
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
import { useIsNativeChatStagedFileInScope } from '../../drafts/native-chat-draft-attachment-staging'
import {
  uploadProgressPercent,
  useNativeChatStagedUploadState
} from '../../drafts/native-chat-staged-uploads'

function dragOriginalImage(
  event: React.DragEvent<HTMLImageElement>,
  original: string,
  blob: Blob,
  source: string,
  label: string
): void {
  const { currentTarget, dataTransfer } = event
  const file = readBrowserAttachmentFile(source)
  const type = blob.type.split(';', 1)[0].trim()
  const extension = type === 'image/jpeg' ? 'jpg' : type.slice('image/'.length)
  const stem = (file?.name ?? label).replace(/\.(?:jpe?g|png|bmp|webp)$/i, '')
  const name = sanitizeAgentSessionAttachmentName(`${stem}.${extension}`)
  // The browser seeds image drags with the rendered thumbnail, including its HTML and file data.
  dataTransfer.items.clear()
  dataTransfer.setData('text/uri-list', original)
  dataTransfer.setData('text/plain', original)
  dataTransfer.setData('DownloadURL', `${type}:${name}:${original}`)
  dataTransfer.items.add(file ?? new File([blob], name, { type }))
  dataTransfer.setDragImage(
    currentTarget,
    currentTarget.naturalWidth / 2,
    currentTarget.naturalHeight / 2
  )
}

/** A thumbnail that asks to open the viewer; it reads its image only near the viewport. `className`
 *  sizes the tile (80 px squares by default) and `imageClassName` fits the image in it. */
export function NativeChatImageTile({
  block,
  runtimeContext,
  stagedScope,
  onOpen,
  preview,
  onRemoteImageLoaded,
  remoteLoaded = false,
  className = 'size-20',
  imageClassName = 'size-full object-cover'
}: {
  block: ImageRef
  runtimeContext: RuntimeFileOperationArgs | null | undefined
  stagedScope?: string | null
  onOpen: () => void
  preview?: TilePreview
  onRemoteImageLoaded?: (url: string) => void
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
      preview={preview}
      className={className}
      imageClassName={imageClassName}
    />
  )
}

function NativeChatImageTileContent({
  block,
  runtimeContext,
  stagedScope,
  onOpen,
  preview,
  className = 'size-20',
  imageClassName = 'size-full object-cover'
}: {
  block: ImageRef
  runtimeContext: RuntimeFileOperationArgs | null | undefined
  stagedScope?: string | null
  onOpen: () => void
  preview?: TilePreview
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
  const label = nativeChatImageLabel(block)
  const viewImageLabel = t('components.native-chat.composer.viewAttachment', 'View image')
  const tooltip = uploadFailed
    ? uploadState.reason
    : uploadProgress !== undefined
      ? `${label} (${uploadProgress}%)`
      : label

  const isCoverTile = /\bobject-cover\b/.test(imageClassName)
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
  useLayoutEffect(() => {
    if (register && key && verdict !== undefined) {
      return register(key, verdict)
    }
    return undefined
  }, [key, register, verdict])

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
        <ImageIcon className="size-4 shrink-0" />
        <span className="max-w-full truncate">{label}</span>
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
        data-native-chat-copy-image-src={copyableNativeChatImageSrc(originalSrc)}
        onClick={onOpen}
        className={cn(
          'flex size-full cursor-zoom-in items-center justify-center overflow-hidden rounded-md border bg-chat-canvas transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          uploadFailed ? 'border-destructive/70' : 'border-border'
        )}
      >
        <img
          src={renderedSrc}
          alt={label}
          decoding="async"
          draggable={Boolean(originalSrc)}
          onDragStart={(event) => {
            if (originalSrc && renderedSrc !== originalSrc && thumbnail.originalBlob) {
              dragOriginalImage(event, originalSrc, thumbnail.originalBlob, source, label)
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
            imageClassName,
            'transition-opacity duration-200',
            (uploadProgress !== undefined || uploadFailed) && 'opacity-55'
          )}
        />
      </button>
      {uploadOverlay}
    </div>
  )
}
