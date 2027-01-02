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
import { cn } from '@/lib/class-names'
import { basename } from '@/lib/path'
import { useTranslate } from '@/i18n/use-translate'
import type { LinkAction } from '@/components/link-actions/link-action-request'
import { jiraImageReference } from '#shared/jira/jira-attachment-image'
import { filesystemPathToFileUri } from '#shared/file-links/file-uri-path'
import {
  createNativeChatFileHref,
  routeNativeChatHref
} from '#shared/native-chat/file-access/native-chat-href-routing'
import {
  NativeChatMarkdownImageOwnerContext,
  nativeChatTranscriptFileLinkContext,
  nativeChatTranscriptFilesContext
} from './native-chat-markdown-image-owner'
import { nativeChatLinkActions } from '../../links/actions/native-chat-link-target-actions'
import { useNativeChatImageOriginal } from './native-chat-image-original'
import { NativeChatImageActionsMenu } from './NativeChatImageActionsMenu'
import { NativeChatImageDownloadButton } from './NativeChatImageDownloadButton'
import { NativeChatImageSpacer } from './NativeChatImageSpacer'
import { NativeChatMarkdownImageLightbox } from './NativeChatMarkdownImageLightbox'
import {
  NativeChatGalleryMessageContext,
  useNativeChatGalleryRecord,
  type NativeChatGalleryImageSource
} from './gallery/native-chat-image-gallery-context'
import { registerNativeChatImageAnnotate } from './native-chat-image-annotate'
import { copyableNativeChatImageSrc } from './native-chat-image-copy'
import type { NativeChatNotesSource } from '../notes/native-chat-media-notes'
import { nominateNativeChatMediaViewerOpener } from '../notes/use-native-chat-media-viewer-focus'
import { resolveNativeChatFileLink } from '../../links/actions/native-chat-file-link'
import { useNativeChatFileLinkClick } from '../../links/actions/use-native-chat-file-link-click'
import { observeTranscriptVisibility } from './native-chat-image-visibility'
import { useFirstLoadScrollHold } from './use-first-load-scroll-hold'
import { useNativeChatMediaHref } from './use-native-chat-media-href'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import { classifyRemoteChatImageUrl } from '#shared/native-chat/media/remote-chat-image-url'
import { NativeChatMarkdownImageLinkContext } from './native-chat-markdown-image-link-context'
import { NativeChatMovedImageGate } from './NativeChatMovedImageGate'
import { NativeChatRemoteImageGate } from './NativeChatRemoteImageGate'
import {
  forgetImageReservation,
  NATIVE_CHAT_IMAGE_SIZE_CLASS,
  nativeChatImageReservable,
  normalizeNativeChatImageSrc,
  rememberImageReservation,
  type NativeChatImageDimensions,
  type NativeChatImageReservation
} from './native-chat-image-reservation'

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
  const filesContext = nativeChatTranscriptFilesContext(owner)
  const identity = filesContext
    ? getLocalImageCacheKey(props.src, filesContext.connectionId, filesContext, IMAGE_ACCESS)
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
  return (
    <NativeChatMovedImageGate src={src} alt={props.alt}>
      {preview}
    </NativeChatMovedImageGate>
  )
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
  const [footprint, setFootprint] = useState<NativeChatImageDimensions | undefined>(
    () => reservation?.dims
  )
  // Latched by a terminal failure until an image really loads, so a failing image never re-holds.
  const [released, setReleased] = useState(false)
  const [loadedDisplaySrc, setLoadedDisplaySrc] = useState<string | null>(null)
  const [decoded, setDecoded] = useState<{ cacheKey: string; src: string }>()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // The viewer's guarded close, for File/Link actions so notes are handed off or kept first.
  const closeThen = useRef<((then: () => void) => void) | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // Opened by Annotate (context menu or the chat's image set): the viewer starts placing notes.
  const [annotatingOnOpen, setAnnotatingOnOpen] = useState(false)
  const [failedSrc, setFailedSrc] = useState<string>()
  // Keeps the actions menu from returning focus while it hands off to a File/Link action.
  const menuHandingOff = useRef(false)
  // Suppresses the viewer's close focus handling only while a deferred action actually runs.
  const runningAfterClose = useRef(false)
  const runtimeContext = nativeChatTranscriptFilesContext(owner)
  const fileLinkContext = nativeChatTranscriptFileLinkContext(owner)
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
    cacheKey,
    retry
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
  // Keep the decoded blob available for byte comparison even if a reread outlasts revocation grace.
  const decodedSrc = decoded?.cacheKey === cacheKey ? decoded.src : undefined
  const previewSrc = loadedSrc ?? (localImageStatus === 'loading' ? decodedSrc : undefined)
  const imageSrc = external || attachment ? src : previewSrc
  const candidateSrc = imageSrc === failedSrc ? undefined : imageSrc
  const { src: readySrc, blocked } = useNativeChatImageOriginal(candidateSrc, decodedSrc, true)
  // A changed file keeps its last picture until the new one is inspected.
  const displaySrc = readySrc ?? (candidateSrc && !blocked ? decodedSrc : undefined)
  if (decoded && (!decodedSrc || decodedSrc !== displaySrc)) {
    setDecoded(undefined)
  }
  useLayoutEffect(() => {
    if (decodedSrc) {
      return holdLocalImageUrl(decodedSrc)
    }
    return undefined
  }, [decodedSrc])
  if (loadedDisplaySrc !== null && loadedDisplaySrc !== displaySrc) {
    setLoadedDisplaySrc(null)
  }
  const activeLocalFailed = Boolean(leaseActive && localSrc && localImageStatus === 'failed')
  // Resolution finished without a readable file: missing, a directory, or no link target.
  const settledWithoutFile = Boolean(
    leaseActive && media.settled && !external && !attachment && !localSrc
  )
  const errored = imageSrc !== undefined && failedSrc === imageSrc
  const forget =
    activeLocalFailed || settledWithoutFile || Boolean(blocked && leaseActive && localSrc)
  if (footprint && forget) {
    setFootprint(undefined)
  }
  if (!released && (errored || blocked || forget)) {
    setReleased(true)
  }
  const reservationKey = reservation?.key
  useEffect(() => {
    if (forget && reservationKey) {
      forgetImageReservation(reservationKey)
    }
  }, [forget, reservationKey])
  const canHold = Boolean(reservation) || Boolean(footprint && localSrc)
  const held = canHold && !released && loadedDisplaySrc === null
  useFirstLoadScrollHold(triggerRef, held && !footprint)
  const onFileLinkClick = useNativeChatFileLinkClick(fileLinkContext)
  // The image's own name, when it has one; a failure in the image set names it.
  const name = alt?.trim() || (target ? basename(target.absolutePath) : '') || undefined
  const title = name ?? t('auto.components.sidebar.MarkdownImageLightbox.image', 'Image')
  if (!visible && (open || menuOpen)) {
    setOpen(false)
    setMenuOpen(false)
    setAnnotatingOnOpen(false)
  }
  const canOfferActions = Boolean(
    fileLinkContext && (target || (!fileLinkContext.wslMove && /^https?:/i.test(src ?? '')))
  )
  // Only a local file can be read to draw on; web and Jira images stay view-only.
  const annotatable = Boolean(target && localSrc && !external && !attachment)
  const handleOpenChange = (nextOpen: boolean): void => {
    if (nextOpen) {
      menuHandingOff.current = false
      runningAfterClose.current = false
      setRetryKey((key) => key + 1)
    } else {
      setMenuOpen(false)
      setAnnotatingOnOpen(false)
    }
    setOpen(nextOpen)
  }
  const annotateImage = (): boolean => {
    const trigger = triggerRef.current
    // The gallery keeps this callback after capture: a removed row can't take the handoff.
    if (!mounted.current || !trigger?.isConnected || !visible || !annotatable || !displaySrc) {
      return false
    }
    nominateNativeChatMediaViewerOpener(trigger)
    setAnnotatingOnOpen(true)
    handleOpenChange(true)
    return true
  }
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
          annotate: annotatable ? annotateImage : undefined,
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
  useLayoutEffect(() => {
    registerNativeChatImageAnnotate(
      triggerRef.current,
      annotatable && displaySrc ? annotateImage : undefined
    )
  })
  const runAction = (action: LinkAction): void => {
    menuHandingOff.current = true
    flushSync(() => setMenuOpen(false))
    const closeWith = closeThen.current
    if (closeWith) {
      // If the guarded close fails the viewer stays and the action never runs, so focus still returns normally.
      closeWith(() => {
        runningAfterClose.current = true
        void action.run()
      })
      return
    }
    runningAfterClose.current = true
    setOpen(false)
    void action.run()
  }
  const copySrc =
    external || attachment || (localImageStatus === 'ready' && decodedSrc === displaySrc)
      ? displaySrc
      : undefined
  const copyAttributes = {
    'data-native-chat-copy-image-src': copyableNativeChatImageSrc(copySrc)
  }
  const viewerSource: NativeChatNotesSource =
    annotatable && target
      ? {
          path: target.absolutePath,
          ...(runtimeContext?.connectionId ? { connectionId: runtimeContext.connectionId } : {})
        }
      : src
        ? { url: src }
        : {}

  return (
    <>
      <ExpandableMarkdownImage
        src={displaySrc}
        alt={title}
        open={open && visible}
        onOpenChange={handleOpenChange}
        lightbox={false}
        triggerLabel={`${t('components.native-chat.composer.viewAttachment', 'View image')}: ${title}`}
        className={cn(
          NATIVE_CHAT_IMAGE_SIZE_CLASS,
          'rounded-md outline outline-1 outline-border/70',
          reservation && loadedDisplaySrc !== null && 'media-stage-crossfade'
        )}
        onError={() => {
          setFailedSrc(imageSrc)
          setFootprint(undefined)
          setReleased(true)
          if (reservationKey) {
            forgetImageReservation(reservationKey)
          }
        }}
        onLoad={(event) => {
          const { naturalWidth: w, naturalHeight: h } = event.currentTarget
          setLoadedDisplaySrc(displaySrc ?? null)
          if (w > 0 && h > 0) {
            setReleased(false)
            setFootprint({ w, h })
            if (reservationKey && nativeChatImageReservable(src)) {
              rememberImageReservation(reservationKey, w, h)
            }
          } else {
            // A dimensionless SVG cannot supply a box for the next visit.
            setReleased(true)
            setFootprint(undefined)
            if (reservationKey) {
              forgetImageReservation(reservationKey)
            }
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
        spacer={
          held &&
          (footprint ? <NativeChatImageSpacer {...footprint} /> : <span className="block h-24" />)
        }
        triggerClassName={
          held
            ? cn(
                'rounded-md',
                !footprint && 'w-full',
                leaseActive ? 'palette-skeleton-bar' : 'palette-skeleton-static'
              )
            : undefined
        }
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
      />
      <NativeChatMarkdownImageLightbox
        open={open && visible}
        onOpenChange={handleOpenChange}
        src={displaySrc}
        copySrc={copySrc}
        imageKey={JSON.stringify([owner?.sessionId, cacheKey, target?.absolutePath ?? src])}
        imageFailed={
          !displaySrc && (activeLocalFailed || Boolean(blocked) || errored || settledWithoutFile)
        }
        onRetryImage={() => {
          // Clear the inline failure latch so URL images request again as well as local ones.
          setFailedSrc(undefined)
          setRetryKey((key) => key + 1)
          retry()
        }}
        title={title}
        source={viewerSource}
        opener={triggerRef}
        annotatable={annotatable}
        startAnnotating={annotatingOnOpen}
        closeThenRef={closeThen}
        onCloseAutoFocus={(event) => {
          if (runningAfterClose.current) {
            event.preventDefault()
          }
        }}
        toolbarActions={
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
                onOpenChange={(nextOpen) => {
                  if (nextOpen) {
                    menuHandingOff.current = false
                  }
                  setMenuOpen(nextOpen)
                }}
                onRun={runAction}
                restoresFocus={() => !menuHandingOff.current && open}
              />
            ) : null}
          </>
        }
      />
    </>
  )
}
