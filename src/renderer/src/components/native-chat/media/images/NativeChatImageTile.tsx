import { useEffect, useRef, useState } from 'react'
import { Image as ImageIcon } from 'lucide-react'
import { cn } from '../../../../lib/class-names'
import { useTranslate } from '../../../../i18n/use-translate'
import { useNativeChatPaneVisible } from '../../pane/ownership/native-chat-pane-lifetime'
import type { RuntimeFileOperationArgs } from '../../../../runtime/files/runtime-file-client-types'
import { copyableNativeChatImageSrc } from './native-chat-image-copy'
import { nativeChatImageLabel } from './native-chat-image-label'
import { observeTranscriptVisibility } from './native-chat-image-visibility'
import {
  classifyRemoteImageRefBlock,
  isApprovedRemoteChatImageUrl
} from '../../../../../../shared/native-chat/media/remote-chat-image-url'
import { NativeChatRemoteImageGate } from './NativeChatRemoteImageGate'
import { ImageLabelChip, useTranscriptImageSrc, type ImageRef } from './transcript-image-source'
import {
  NativeChatUploadFailedAlert,
  NativeChatUploadProgressRing
} from '../../files/NativeChatUploadProgressRing'
import { isNativeChatStagedUploadPath } from '../../drafts/native-chat-draft-attachment-staging'
import {
  uploadProgressPercent,
  useNativeChatStagedUploadState
} from '../../drafts/native-chat-staged-uploads'

/** A thumbnail that asks to open the viewer; it reads its image only near the viewport. `className`
 *  sizes the tile (80 px squares by default) and `imageClassName` fits the image in it. */
export function NativeChatImageTile({
  block,
  runtimeContext,
  onOpen,
  onRemoteImageLoaded,
  remoteLoaded = false,
  failureFallback,
  className = 'size-20',
  imageClassName = 'size-full object-cover'
}: {
  block: ImageRef
  runtimeContext: RuntimeFileOperationArgs | null | undefined
  onOpen: () => void
  onRemoteImageLoaded?: (url: string) => void
  remoteLoaded?: boolean
  failureFallback?: React.ReactNode
  className?: string
  imageClassName?: string
}): React.JSX.Element {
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
            onOpen={onOpen}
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
      onOpen={onOpen}
      failureFallback={failureFallback}
      className={className}
      imageClassName={imageClassName}
    />
  )
}

function NativeChatImageTileContent({
  block,
  runtimeContext,
  onOpen,
  failureFallback,
  className = 'size-20',
  imageClassName = 'size-full object-cover'
}: {
  block: ImageRef
  runtimeContext: RuntimeFileOperationArgs | null | undefined
  onOpen: () => void
  failureFallback?: React.ReactNode
  className?: string
  imageClassName?: string
}): React.JSX.Element {
  const t = useTranslate()
  const paneVisible = useNativeChatPaneVisible()
  const [near, setNear] = useState(false)
  const [thumbnailErrorSrc, setThumbnailErrorSrc] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  if (!paneVisible && near) {
    setNear(false)
  }
  const active = near && paneVisible
  if (!active && thumbnailErrorSrc !== null) {
    setThumbnailErrorSrc(null)
  }
  const uploadState = useNativeChatStagedUploadState(block.path)
  const uploadProgress = uploadProgressPercent(uploadState)
  const uploadFailed = uploadState?.status === 'failed'
  const effectiveContext =
    block.path && (uploadState !== undefined || isNativeChatStagedUploadPath(block.path))
      ? ({ target: { kind: 'local' }, worktreeId: null, worktreePath: null } as const)
      : runtimeContext
  const { source, displaySrc, external, readFailed } = useTranscriptImageSrc(
    block,
    effectiveContext,
    active
  )
  const label = nativeChatImageLabel(block)
  const viewImageLabel = t('components.native-chat.composer.viewAttachment', 'View image')
  const tooltip = uploadFailed
    ? uploadState.reason
    : uploadProgress !== undefined
      ? `${label} (${uploadProgress}%)`
      : label

  useEffect(() => {
    const element = paneVisible ? ref.current : null
    return element ? observeTranscriptVisibility(element, setNear) : undefined
  }, [paneVisible])

  const previewable = Boolean(source) && (external || runtimeContext !== null)
  const showPreview =
    previewable && active && Boolean(displaySrc) && displaySrc !== thumbnailErrorSrc

  if (failureFallback && (readFailed || (displaySrc && displaySrc === thumbnailErrorSrc))) {
    return (
      <div ref={ref} className="min-w-0">
        {failureFallback}
      </div>
    )
  }
  if (!previewable) {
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
        data-native-chat-copy-image-src={copyableNativeChatImageSrc(displaySrc)}
        onClick={onOpen}
        className={cn(
          'flex size-full cursor-zoom-in items-center justify-center overflow-hidden rounded-md border bg-chat-canvas transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          uploadFailed ? 'border-destructive/70' : 'border-border'
        )}
      >
        <img
          src={displaySrc}
          alt={label}
          onError={() => setThumbnailErrorSrc(displaySrc ?? null)}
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
