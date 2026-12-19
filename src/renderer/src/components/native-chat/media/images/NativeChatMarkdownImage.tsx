import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ExpandableMarkdownImage } from '@/components/comment-markdown/MarkdownImageLightbox'
import {
  GitHubUserAttachmentImage,
  isGitHubUserAttachmentUrl
} from '@/components/comment-markdown/comment-markdown-github-attachment-media'
import { holdLocalImageUrl } from '@/components/editor/document-images/local-image-cache-pinning'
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
import { useNativeChatImageOriginal } from './native-chat-image-original'
import { NativeChatImageActionsMenu } from './NativeChatImageActionsMenu'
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
import { NativeChatMediaViewer } from '../notes/NativeChatMediaViewer'
import { ImagePreviewStatus } from './transcript-image-source'

export { NativeChatMarkdownImageLinkContext }
const IMAGE_ACCESS = chatImageAccess()

type MarkdownImageProps = {
  src?: string
  alt?: string
}

export function NativeChatMarkdownImage(props: MarkdownImageProps): React.JSX.Element | null {
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  if (!props.src) {
    return props.alt ? <span>{props.alt}</span> : null
  }
  const src =
    props.src.startsWith('//') && /^https?:$/.test(window.location.protocol)
      ? `${window.location.protocol}${props.src}`
      : props.src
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
  const preview = (
    <NativeChatMarkdownImagePreview
      key={[owner?.sessionId, identity, src].join('\0')}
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

function NativeChatMarkdownImagePreview({ src, alt }: MarkdownImageProps): React.JSX.Element {
  const t = useTranslate()
  const onLinkClick = useNativeChatLinkClick()
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const linkedHref = useContext(NativeChatMarkdownImageLinkContext)
  const [open, setOpen] = useState(false)
  const [near, setNear] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  const [footprint, setFootprint] = useState<{ width: number; aspectRatio: string }>()
  const [decoded, setDecoded] = useState<{ cacheKey: string; src: string }>()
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
  const visible = owner?.isVisible ?? true
  if (!visible && near) {
    setNear(false)
  }
  const leaseActive = visible && (near || open)
  if (!leaseActive && !external && !attachment && failedSrc !== undefined) {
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
  const localSrc =
    !external && !attachment && target ? filesystemPathToFileUri(target.absolutePath) : undefined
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
    return observeTranscriptVisibility(element, (nextNear) => {
      if (!nextNear && element.querySelector('img')?.naturalWidth) {
        const { width, height } = element.getBoundingClientRect()
        if (width > 0 && height > 0) {
          setFootprint({ width, aspectRatio: `${width} / ${height}` })
        }
      }
      setNear(nextNear)
    })
  }, [visible])
  // Keep the decoded blob available for byte comparison even if a reread outlasts revocation grace.
  const decodedSrc = decoded?.cacheKey === cacheKey ? decoded.src : undefined
  const previewSrc = loadedSrc ?? (localImageStatus === 'loading' ? decodedSrc : undefined)
  const imageSrc = external || attachment ? src : previewSrc
  const candidateSrc = imageSrc === failedSrc ? undefined : imageSrc
  const { src: displaySrc, blocked } = useNativeChatImageOriginal(candidateSrc, decodedSrc)
  if (decoded && (!decodedSrc || decodedSrc !== displaySrc)) {
    setDecoded(undefined)
  }
  useLayoutEffect(() => {
    if (decodedSrc) {
      return holdLocalImageUrl(decodedSrc)
    }
    return undefined
  }, [decodedSrc])
  if (footprint && leaseActive && localSrc && (blocked || localImageStatus === 'failed')) {
    setFootprint(undefined)
  }
  const holdFootprint = Boolean(footprint && localSrc && (!displaySrc || displaySrc !== decodedSrc))
  const onFileLinkClick = useNativeChatFileLinkClick(fileLinkContext)
  // The image's own name, when it has one; a failure in the image set names it.
  const name = alt?.trim() || (target ? basename(target.absolutePath) : '') || undefined
  const title = name ?? t('auto.components.sidebar.MarkdownImageLightbox.image', 'Image')
  if (!visible && (open || menuOpen)) {
    setOpen(false)
    setMenuOpen(false)
  }
  const canOfferActions = Boolean(fileLinkContext && (target || /^https?:/i.test(src ?? '')))
  const galleryMessageId = useContext(NativeChatGalleryMessageContext)
  const gallerySource: NativeChatGalleryImageSource | null =
    (external || attachment) && src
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
          ready: Boolean(displaySrc),
          image: {
            title,
            label: name,
            source: gallerySource,
            validatedSrc: displaySrc,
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
    })
    void action.run()
  }
  const copySrc =
    external || attachment || (localImageStatus === 'ready' && decodedSrc === displaySrc)
      ? displaySrc
      : undefined
  const copyAttributes = {
    'data-native-chat-copy-image-src': copyableNativeChatImageSrc(copySrc)
  }

  return (
    <ExpandableMarkdownImage
      src={displaySrc}
      alt={title}
      open={open && visible}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          handingOff.current = false
          setRetryKey((key) => key + 1)
        }
        setOpen(nextOpen)
        if (!nextOpen) {
          setMenuOpen(false)
        }
      }}
      triggerLabel={`${t('components.native-chat.composer.viewAttachment', 'View image')}: ${title}`}
      className="max-h-96 max-w-full rounded-md object-contain outline outline-1 outline-border/70"
      onError={() => {
        setFailedSrc(imageSrc)
        setFootprint(undefined)
      }}
      onLoad={() => {
        const bounds = triggerRef.current?.getBoundingClientRect()
        if (bounds && bounds.width > 0 && bounds.height > 0) {
          setFootprint({ width: bounds.width, aspectRatio: `${bounds.width} / ${bounds.height}` })
        }
        if (cacheKey && displaySrc?.startsWith('blob:')) {
          setDecoded({ cacheKey, src: displaySrc })
        }
      }}
      triggerAttributes={{
        ...copyAttributes,
        'data-native-chat-gallery-item': gallery ? '' : undefined
      }}
      triggerRef={triggerRef}
      triggerStyle={holdFootprint ? footprint : undefined}
      // Wrapping fallback text must not grow the measured box and bring it back into view.
      triggerClassName={holdFootprint ? '[contain:size] overflow-clip' : undefined}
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
      viewer={
        <NativeChatMediaViewer
          open={open && visible}
          onOpenChange={(nextOpen) => {
            setOpen(nextOpen)
            if (!nextOpen) {
              setMenuOpen(false)
            }
          }}
          src={copySrc ?? null}
          imageFailed={
            !displaySrc && (blocked || Boolean(failedSrc) || localImageStatus === 'failed')
          }
          validatedSrc={displaySrc}
          validatedPreviewSrc={displaySrc}
          title={title}
          source={{}}
          opener={triggerRef}
          annotatable={false}
          fallback={<ImagePreviewStatus failedName={title} />}
          loadingFallback={<ImagePreviewStatus />}
          copySrc={copyableNativeChatImageSrc(copySrc)}
          onInteractOutside={keepPreviewOpenForChatMenu}
          onCloseAutoFocus={(event) => {
            if (handingOff.current) {
              event.preventDefault()
            }
          }}
          fileMenu={() =>
            canOfferActions ? (
              <NativeChatImageActionsMenu
                href={imageHref}
                fileLinkContext={fileLinkContext}
                isFile={Boolean(target)}
                open={menuOpen}
                onOpenChange={setMenuOpen}
                onRun={runAction}
                restoresFocus={() => !handingOff.current && open}
              />
            ) : null
          }
        />
      }
    />
  )
}
