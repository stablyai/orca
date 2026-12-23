import { useContext, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ExpandableMarkdownImage } from '@/components/comment-markdown/MarkdownImageLightbox'
import {
  GitHubUserAttachmentImage,
  isGitHubUserAttachmentUrl
} from '@/components/comment-markdown/comment-markdown-github-attachment-media'
import {
  getLocalImageCacheKey,
  useLocalImageSrcResult
} from '@/components/editor/document-images/useLocalImageSrc'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { basename } from '@/lib/path'
import { useTranslate } from '@/i18n/use-translate'
import type { LinkAction } from '@/components/link-actions/link-action-request'
import { jiraImageReference } from '../../../../../../shared/jira/jira-attachment-image'
import { filesystemPathToFileUri } from '../../../../../../shared/file-links/file-uri-path'
import {
  createNativeChatFileHref,
  routeNativeChatHref
} from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import {
  NativeChatMarkdownImageOwnerContext,
  nativeChatImageFileLinkContext
} from './native-chat-markdown-image-owner'
import { nativeChatLinkActions } from '../../links/actions/native-chat-link-target-actions'
import { containThumbnailDisplayStyle } from './native-chat-image-thumbnail'
import { NativeChatImageActionsMenu } from './NativeChatImageActionsMenu'
import { NativeChatImageDownloadButton } from './NativeChatImageDownloadButton'
import { NativeChatImageUnavailable } from './NativeChatImageUnavailable'
import {
  NativeChatGalleryMessageContext,
  useNativeChatGalleryRecord,
  type NativeChatGalleryImageSource
} from './gallery/native-chat-image-gallery-context'
import { copyableNativeChatImageSrc, keepPreviewOpenForChatMenu } from './native-chat-image-copy'
import { resolveNativeChatFileLink } from '../../links/actions/native-chat-file-link'
import { useNativeChatFileLinkClick } from '../../links/actions/use-native-chat-file-link-click'
import { observeTranscriptVisibility } from './native-chat-image-visibility'
import { useNativeChatMediaHref } from './use-native-chat-media-href'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import { classifyRemoteChatImageUrl } from '../../../../../../shared/native-chat/media/remote-chat-image-url'
import { NativeChatMarkdownImageLinkContext } from './native-chat-markdown-image-link-context'
import { NativeChatRemoteImageGate } from './NativeChatRemoteImageGate'
import {
  normalizeNativeChatImageSrc,
  type NativeChatImageReservation
} from './native-chat-image-reservation'
import {
  useNativeChatMarkdownImageFootprint,
  useNativeChatMarkdownImageSource
} from './use-native-chat-markdown-image-source'

export { NativeChatMarkdownImageLinkContext }
const IMAGE_ACCESS = chatImageAccess()

type MarkdownImageProps = {
  src?: string
  alt?: string
  /** The deferred placeholder's remembered box; only inline transcript images hold one. */
  reservation?: NativeChatImageReservation
}

export function NativeChatMarkdownImage(props: MarkdownImageProps): React.JSX.Element | null {
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  if (!props.src) {
    return props.alt ? <span>{props.alt}</span> : null
  }
  const src = normalizeNativeChatImageSrc(props.src, window.location.protocol)
  if (isGitHubUserAttachmentUrl(props.src)) {
    // Why: these stay out of the chat's image set. They show a separately resolved, short-lived
    // URL and fall back to a link, so a captured source could be stale by the time it is shown.
    return <GitHubUserAttachmentImage src={props.src} alt={props.alt} />
  }
  const remote = classifyRemoteChatImageUrl(src)
  const identity = owner?.runtimeContext
    ? getLocalImageCacheKey(
        props.src,
        owner.runtimeContext.connectionId,
        owner.runtimeContext,
        IMAGE_ACCESS
      )
    : 'unresolved'
  const previewKey = [owner?.sessionId, identity, src]
  if (props.reservation) {
    previewKey.push(props.reservation.key)
  }
  const preview = (
    <NativeChatMarkdownImagePreview
      key={previewKey.join('\0')}
      {...props}
      src={remote ? remote.url : src}
    />
  )
  if (remote) {
    return (
      <NativeChatRemoteImageGate
        key={remote.url}
        remote={remote}
        alt={props.alt}
        renderLoaded={() => preview}
      />
    )
  }
  return preview
}

function NativeChatMarkdownImagePreview({
  src,
  alt,
  reservation
}: MarkdownImageProps): React.JSX.Element {
  const t = useTranslate()
  const onLinkClick = useNativeChatLinkClick()
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const linkedHref = useContext(NativeChatMarkdownImageLinkContext)
  const [open, setOpen] = useState(false)
  const [near, setNear] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  const [heldOpenSrc, setHeldOpenSrc] = useState<string>()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [failedSrc, setFailedSrc] = useState<string>()
  const handingOff = useRef(false)
  const runtimeContext = owner?.runtimeContext ?? null
  const fileLinkContext = nativeChatImageFileLinkContext(owner)
  const route = routeNativeChatHref(src)
  const originalImageHref =
    route.kind === 'file' ? createNativeChatFileHref(route.pathText, 'literal') : src
  const external = Boolean(src && /^(?:https?|data|blob):/i.test(src))
  const attachment = src ? jiraImageReference(src) !== null : false
  const isLocal = !external && !attachment
  const inlineExternal = Boolean(src && /^(?:data|blob):/i.test(src))
  const visible = owner?.isVisible ?? true
  if (!visible && near) {
    setNear(false)
  }
  const leaseActive = visible && (near || open)
  if (!leaseActive && isLocal && failedSrc !== undefined) {
    setFailedSrc(undefined)
  }
  const media = useNativeChatMediaHref({
    href: originalImageHref,
    runtimeContext,
    tabId: fileLinkContext?.sourceTabId,
    sessionId: owner?.sessionId,
    active: leaseActive,
    retryKey,
    cwd: fileLinkContext?.pathBase
  })
  const imageHref = media.href
  const imageRuntimeContext =
    runtimeContext && media.expectedEnvironmentPairingRevision !== undefined
      ? {
          ...runtimeContext,
          expectedEnvironmentPairingRevision: media.expectedEnvironmentPairingRevision
        }
      : runtimeContext
  const target = resolveNativeChatFileLink(imageHref, fileLinkContext)
  const localSrc = isLocal && target ? filesystemPathToFileUri(target.absolutePath) : undefined
  const {
    src: loadedSrc,
    status: localImageStatus,
    cacheKey
  } = useLocalImageSrcResult(
    leaseActive ? localSrc : undefined,
    target?.absolutePath ?? '',
    runtimeContext?.connectionId,
    imageRuntimeContext,
    IMAGE_ACCESS,
    retryKey
  )
  useEffect(() => {
    if (!visible) {
      return
    }
    const element = triggerRef.current
    if (!element) {
      return
    }
    return observeTranscriptVisibility(element, setNear)
  }, [visible])
  const imageSrc = isLocal ? loadedSrc : src
  const display = useNativeChatMarkdownImageSource({
    imageSrc,
    failedSrc,
    isLocal,
    inlineExternal,
    localImageStatus,
    cacheKey,
    visible,
    leaseActive,
    open,
    heldOpenSrc
  })
  const footprintState = useNativeChatMarkdownImageFootprint({
    src,
    reservation,
    imageSrc,
    failedSrc,
    isLocal,
    inlineExternal,
    localSrc,
    localImageStatus,
    mediaSettled: media.settled,
    leaseActive,
    renderedSrc: display.renderedSrc,
    blocked: display.blocked
  })
  const onFileLinkClick = useNativeChatFileLinkClick(fileLinkContext)
  // The image's own name, when it has one; a failure in the image set names it.
  const name = alt?.trim() || (target ? basename(target.absolutePath) : '') || undefined
  const title = name ?? t('auto.components.sidebar.MarkdownImageLightbox.image', 'Image')
  if (!visible && (open || menuOpen || heldOpenSrc !== undefined)) {
    setOpen(false)
    setMenuOpen(false)
    setHeldOpenSrc(undefined)
  }
  const canOfferActions = Boolean(fileLinkContext && (target || /^https?:/i.test(src ?? '')))
  const galleryMessageId = useContext(NativeChatGalleryMessageContext)
  const gallerySource: NativeChatGalleryImageSource | null =
    !isLocal && src
      ? { kind: 'url', url: src }
      : localSrc && target
        ? {
            kind: 'local',
            rawSrc: localSrc,
            filePath: target.absolutePath,
            connectionId: runtimeContext?.connectionId,
            runtimeContext: imageRuntimeContext,
            access: IMAGE_ACCESS
          }
        : null
  const gallery = useNativeChatGalleryRecord(
    triggerRef,
    galleryMessageId && gallerySource
      ? {
          kind: 'image',
          messageId: galleryMessageId,
          near,
          ready: Boolean(display.renderedSrc),
          image: {
            title,
            label: name,
            source: gallerySource,
            validatedSrc: display.liveOriginalSrc,
            actions: canOfferActions ? { href: imageHref, isFile: Boolean(target) } : undefined
          }
        }
      : null
  )
  const runAction = (action: LinkAction): void => {
    handingOff.current = true
    flushSync(() => {
      setMenuOpen(false)
      setOpen(false)
      setHeldOpenSrc(undefined)
    })
    void action.run()
  }
  const copySrc =
    !isLocal || (localImageStatus === 'ready' && !display.previousSrc && display.decodedCurrent)
      ? display.validatedOriginalSrc
      : undefined
  const copyAttributes = {
    'data-native-chat-copy-image-src': copyableNativeChatImageSrc(copySrc)
  }

  return (
    <ExpandableMarkdownImage
      src={display.renderedSrc}
      dialogSrc={display.liveOriginalSrc ?? null}
      imageStyle={
        display.isDownscaledThumbnail
          ? containThumbnailDisplayStyle(display.sourceSize, 96)
          : undefined
      }
      alt={title}
      open={open && visible}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          handingOff.current = false
          setRetryKey((key) => key + 1)
        } else {
          setMenuOpen(false)
        }
        setHeldOpenSrc(
          nextOpen && display.liveOriginalSrc?.startsWith('blob:')
            ? display.liveOriginalSrc
            : undefined
        )
        setOpen(nextOpen)
      }}
      triggerLabel={`${t('components.native-chat.composer.viewAttachment', 'View image')}: ${title}`}
      className="max-h-96 max-w-full rounded-md object-contain outline outline-1 outline-border/70"
      onError={() => {
        if (display.liveOriginalSrc && display.renderedSrc !== display.liveOriginalSrc) {
          display.fallbackToOriginal(display.liveOriginalSrc)
          return
        }
        // A stale previous-read thumbnail error must not forget the reservation while the reread is still loading.
        if (display.previousSrc && !display.liveOriginalSrc) {
          return
        }
        setFailedSrc(display.liveOriginalSrc ?? imageSrc)
        footprintState.recordFailure()
      }}
      onLoad={(event) => {
        footprintState.recordLoad(
          event.currentTarget.naturalWidth,
          event.currentTarget.naturalHeight,
          display.isDownscaledThumbnail,
          display.sourceSize,
          display.renderedSrc
        )
        if (display.liveOriginalSrc && display.renderedSrc) {
          display.markDecoded(display.liveOriginalSrc, display.renderedSrc)
        }
      }}
      triggerAttributes={{
        ...copyAttributes,
        'data-native-chat-gallery-item': gallery ? '' : undefined
      }}
      triggerRef={triggerRef}
      triggerStyle={footprintState.triggerStyle}
      triggerClassName={footprintState.triggerClassName}
      onClick={(event) => {
        const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
        if (!modified && gallery?.tryOpen(event.currentTarget)) {
          event.preventDefault()
          return
        }
        if (modified) {
          if (route.kind === 'file' && imageHref) {
            onFileLinkClick?.(event, imageHref)
          } else {
            onLinkClick?.(event, src)
          }
          event.preventDefault()
        }
      }}
      onAuxClick={(event) => {
        if (event.button === 1 && linkedHref) {
          event.stopPropagation()
          const linkedRoute = routeNativeChatHref(linkedHref)
          if (linkedRoute.kind === 'web' && /^https?:/i.test(linkedRoute.url)) {
            event.preventDefault()
            const actions = nativeChatLinkActions(linkedHref, fileLinkContext)
            if (actions) {
              void actions.primary.run()
            } else {
              window.open(linkedRoute.url, '_blank', 'noopener,noreferrer')
            }
          } else {
            onLinkClick?.(event, linkedHref)
          }
        }
      }}
      dialogProps={{
        fallback: <NativeChatImageUnavailable />,
        canCopy: Boolean(copySrc),
        onCloseAutoFocus: (event) => {
          if (handingOff.current) {
            event.preventDefault()
          }
        },
        onInteractOutside: keepPreviewOpenForChatMenu,
        ...copyAttributes,
        toolbarActions: (
          <>
            {copySrc ? (
              <NativeChatImageDownloadButton
                src={copySrc}
                title={title}
                source={target ? { path: target.absolutePath } : { url: src }}
              />
            ) : null}
            {canOfferActions ? (
              <NativeChatImageActionsMenu
                href={imageHref}
                fileLinkContext={fileLinkContext}
                isFile={Boolean(target)}
                open={menuOpen}
                onOpenChange={setMenuOpen}
                onRun={runAction}
                restoresFocus={() => !handingOff.current && open}
              />
            ) : null}
          </>
        )
      }}
    />
  )
}
