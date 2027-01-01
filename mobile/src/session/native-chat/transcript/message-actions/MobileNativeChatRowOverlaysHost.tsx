import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction
} from 'react'
import type { AgentSessionRewindSurface } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  decodeSvgBase64,
  readSvgIntrinsicSize,
  type SvgIntrinsicSize
} from '#shared/file-preview/svg-document'
import { triggerMediumImpact } from '../../../../platform/haptics/haptics'
import { MobileImageViewer } from '../../../../files/media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../visual/MobileImageViewerActions'
import {
  createMobileNativeChatImageSet,
  type MobileNativeChatImageSet
} from './mobile-native-chat-image-set'
import { MobileNativeChatMessageActionsSheet } from './MobileNativeChatMessageActionsSheet'
import { MobileLinkActionSheet } from '../../../../browser/link-open/MobileLinkActionSheet'
import { openMobileWebLink } from '../../../../browser/link-open/mobile-web-link-open'
import type { MobileLinkOpenMode } from '../../../../storage/preferences'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import {
  MobileNativeChatRowOverlaysContext,
  type MobileNativeChatRowActionsOptions,
  type MobileNativeChatViewedImage
} from './mobile-native-chat-row-overlays'
import {
  useMobileNativeChatConversationState,
  type MobileNativeChatConversation
} from '../../conversation/use-mobile-native-chat-conversation-state'
import type { MobileNativeChatImageSource } from '../../visual/mobile-native-chat-image-preview'
import {
  MobileNativeChatRewindContext,
  type MobileNativeChatRewindUnavailable
} from './mobile-native-chat-rewind-context'
import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { recomputeOn } from '../../../../hooks/recompute-on'
import { sayMobileNativeChatRewind } from '../../history/mobile-native-chat-rewind-copy'
import { useMobileNativeChatRewindDialog } from './use-mobile-native-chat-rewind-dialog'
import { MobileNativeChatRewindDialog } from './MobileNativeChatRewindDialog'

export function MobileNativeChatRowOverlaysHost({
  conversation,
  imageSource,
  onOpenUrlInOrca,
  linkOpenMode,
  rewind,
  rewindUnavailable = null,
  editDraft,
  children
}: {
  conversation: MobileNativeChatConversation
  imageSource?: MobileNativeChatImageSource
  /** Absent where the host can't open a browser tab for this chat. */
  onOpenUrlInOrca?: (url: string) => void
  linkOpenMode: MobileLinkOpenMode
  /** The chat's "Rewind to here"; absent where it can't rewind. */
  rewind?: AgentSessionRewindSurface
  rewindUnavailable?: MobileNativeChatRewindUnavailable | null
  /** The chat composer's draft, which Select text can quote into; absent where there is no composer. */
  editDraft?: Dispatch<SetStateAction<string>>
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useMobileTranslation()
  const hostUpdateLine = useHostUpdateToast().message
  const unavailableLine =
    rewindUnavailable?.kind === 'host-update'
      ? hostUpdateLine
      : sayMobileNativeChatRewind(
          rewindUnavailable?.kind === 'notice' ? rewindUnavailable.notice : 'unsupported',
          t
        )
  const {
    openRewind,
    dialog,
    close: closeRewind
  } = useMobileNativeChatRewindDialog(rewind, unavailableLine)
  // Keep pressed message text with its conversation so streaming cannot rewrite an open sheet.
  const [shown, setShown] = useMobileNativeChatConversationState<{
    image?: MobileNativeChatViewedImage
    actionsFor?: { message: NativeChatMessage; rewindable?: true }
    link?: string
  }>(conversation)
  const images = useMemo(() => createMobileNativeChatImageSet(), [])
  // Absent until a shown composer slot reports in, so no view state can quote into a hidden draft.
  const [composerPresent, setComposerPresent] = useState(false)
  // Why a ref: every markdown block reads openLink, so a reconnect must not change its identity.
  const linkRouteRef = useRef({ linkOpenMode, onOpenUrlInOrca })
  useLayoutEffect(() => {
    linkRouteRef.current = { linkOpenMode, onOpenUrlInOrca }
  }, [linkOpenMode, onOpenUrlInOrca])
  const routeLink = useCallback((url: string, ask: (url: string) => void) => {
    const route = linkRouteRef.current
    openMobileWebLink(url, route.linkOpenMode, route.onOpenUrlInOrca, ask)
  }, [])
  const overlays = useMemo(
    () => ({
      openImage: (image: MobileNativeChatViewedImage) => setShown({ image }),
      registerImage: images.add,
      failImage: images.fail,
      openActions: (
        message: NativeChatMessage,
        via: 'longPress' | 'press' = 'longPress',
        options?: MobileNativeChatRowActionsOptions
      ) => {
        if (via === 'longPress') {
          triggerMediumImpact()
        }
        setShown({ actionsFor: { message, ...(options?.rewindable ? { rewindable: true } : {}) } })
      },
      openRewind,
      imageSource,
      routeLink,
      openLinkInOrca: onOpenUrlInOrca,
      reportComposerPresent: setComposerPresent
    }),
    [setShown, openRewind, imageSource, images, routeLink, onOpenUrlInOrca]
  )
  const openLink = useCallback(
    (url: string) => routeLink(url, (link) => setShown({ link })),
    [routeLink, setShown]
  )
  // Memoize overlay callbacks so streamed words cannot rebuild them.
  const opened = useMemo(() => {
    const close = () => setShown(null)
    return shown?.image ? (
      <TranscriptImageViewer
        images={images}
        image={shown.image}
        onView={(image) => setShown({ image })}
        onClose={close}
      />
    ) : shown?.actionsFor ? (
      <MobileNativeChatMessageActionsSheet
        message={shown.actionsFor.message}
        rewindable={shown.actionsFor.rewindable}
        rewindUnavailableMessage={unavailableLine}
        editDraft={composerPresent ? editDraft : undefined}
        onClose={close}
      />
    ) : shown?.link ? (
      <MobileLinkActionSheet url={shown.link} onClose={close} openInOrca={onOpenUrlInOrca} />
    ) : null
  }, [shown, setShown, images, onOpenUrlInOrca, unavailableLine, editDraft, composerPresent])
  return (
    <MobileNativeChatRowOverlaysContext.Provider value={overlays}>
      <MarkdownLinkHandlerContext.Provider value={openLink}>
        <MobileNativeChatRewindContext.Provider value={rewind}>
          {children}
          {opened}
        </MobileNativeChatRewindContext.Provider>
      </MarkdownLinkHandlerContext.Provider>
      {dialog ? <MobileNativeChatRewindDialog dialog={dialog} onClose={closeRewind} /> : null}
    </MobileNativeChatRowOverlaysContext.Provider>
  )
}

const SVG_DATA_URI = 'data:image/svg+xml;base64,'

/** An SVG's size from its markup: browsers measure one with no width or height inside 300×150. */
function viewedSvgSize(uri: string | null): SvgIntrinsicSize | null {
  const markup = uri?.startsWith(SVG_DATA_URI)
    ? decodeSvgBase64(uri.slice(SVG_DATA_URI.length))
    : null
  const size = markup === null ? null : readSvgIntrinsicSize(markup)
  // Absurd lengths overflow to Infinity or NaN, which the viewer cannot lay out.
  return size && Number.isFinite(size.width * size.height) ? size : null
}

// Subscribes here, not in the host, so images mounting under a streaming reply redraw only an open viewer.
function TranscriptImageViewer({
  images,
  image,
  onView,
  onClose
}: {
  images: MobileNativeChatImageSet
  image: MobileNativeChatViewedImage
  onView: (image: MobileNativeChatViewedImage) => void
  onClose: () => void
}): React.JSX.Element {
  const version = useSyncExternalStore(images.subscribe, images.version, images.version)
  const place = recomputeOn([version], () => images.place(image))
  const { previous, next } = place ?? {}
  const current = place?.current ?? images.latest(image)
  const svgSize = useMemo(() => viewedSvgSize(current.uri), [current.uri])
  return (
    <MobileImageViewer
      uri={current.uri}
      label={current.label}
      // A row the list dropped mid-read will never deliver its image.
      failed={current.failed || (!place && !current.uri)}
      occurrence={image}
      size={svgSize}
      upscale={current.uri?.startsWith(SVG_DATA_URI)}
      thumbnail={() => current.thumbnail?.() ?? images.node(current)}
      onLoad={() => images.recover(current)}
      onError={() => images.fail(current)}
      actions={MobileImageViewerActions}
      onClose={onClose}
      {...(previous || next
        ? {
            onPrevious: previous ? () => onView(previous) : null,
            onNext: next ? () => onView(next) : null
          }
        : {})}
    />
  )
}
