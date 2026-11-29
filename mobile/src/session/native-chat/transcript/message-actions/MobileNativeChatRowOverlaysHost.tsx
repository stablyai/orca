import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type { AgentSessionRewindSurface } from '../../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { triggerMediumImpact } from '../../../../platform/haptics/haptics'
import { MobileImageViewer } from '../../../../files/media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../visual/MobileImageViewerActions'
import { MobileNativeChatMessageActionsSheet } from './MobileNativeChatMessageActionsSheet'
import { MobileLinkActionSheet } from '../../../../browser/link-open/MobileLinkActionSheet'
import { openMobileWebLink } from '../../../../browser/link-open/mobile-web-link-open'
import type { MobileLinkOpenMode } from '../../../../storage/preferences'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import {
  MobileNativeChatRowOverlaysContext,
  type MobileNativeChatImageGroup,
  type MobileNativeChatRowOverlays
} from './mobile-native-chat-row-overlays'
import {
  useMobileNativeChatConversationState,
  type MobileNativeChatConversation
} from '../../conversation/use-mobile-native-chat-conversation-state'
import type { MobileNativeChatImageSource } from '../../visual/mobile-native-chat-image-preview'
import { useMobileNativeChatHostImages } from '../../visual/use-mobile-native-chat-host-images'
import { MobileNativeChatRewindContext } from './mobile-native-chat-rewind-context'
import { useMobileNativeChatRewindDialog } from './use-mobile-native-chat-rewind-dialog'
import { MobileNativeChatRewindDialog } from './MobileNativeChatRewindDialog'

export function MobileNativeChatRowOverlaysHost({
  conversation,
  imageSource,
  onOpenUrlInOrca,
  linkOpenMode,
  rewind,
  children
}: {
  conversation: MobileNativeChatConversation
  imageSource?: MobileNativeChatImageSource
  /** Absent where the host can't open a browser tab for this chat. */
  onOpenUrlInOrca?: (url: string) => void
  linkOpenMode: MobileLinkOpenMode
  /** The chat's "Rewind to here"; absent where it can't rewind. */
  rewind?: AgentSessionRewindSurface
  children?: React.ReactNode
}): React.JSX.Element {
  const { openRewind, dialog, close: closeRewind } = useMobileNativeChatRewindDialog(rewind)
  // Keep pressed message text with its conversation so streaming cannot rewrite an open sheet.
  const [shown, setShown] = useMobileNativeChatConversationState<{
    image?: { uri: string; label: string }
    imageGroup?: MobileNativeChatImageGroup
    source?: MobileNativeChatImageSource
    actionsFor?: NativeChatMessage
    link?: string
  }>(conversation)
  const overlays = useMemo<MobileNativeChatRowOverlays>(
    () => ({
      openImage: (image) => {
        if (!('images' in image)) {
          setShown({ image })
        } else if (image.images[image.index]) {
          setShown({ imageGroup: image, source: imageSource })
        }
      },
      openActions: (actionsFor: NativeChatMessage) => {
        triggerMediumImpact()
        setShown({ actionsFor })
      },
      openRewind,
      imageSource
    }),
    [setShown, openRewind, imageSource]
  )
  // Why a ref: every markdown block reads openLink, so a reconnect must not change its identity.
  const linkRouteRef = useRef({ linkOpenMode, onOpenUrlInOrca })
  useLayoutEffect(() => {
    linkRouteRef.current = { linkOpenMode, onOpenUrlInOrca }
  }, [linkOpenMode, onOpenUrlInOrca])
  const openLink = useCallback(
    (url: string) => {
      const route = linkRouteRef.current
      openMobileWebLink(url, route.linkOpenMode, route.onOpenUrlInOrca, (link) =>
        setShown({ link })
      )
    },
    [setShown]
  )
  // Memoize overlay callbacks so streamed words cannot rebuild them.
  const opened = useMemo(() => {
    const close = () => setShown(null)
    const group = shown?.imageGroup
    const source = shown?.source
    return shown?.image ? (
      <MobileImageViewer {...shown.image} actions={MobileImageViewerActions} onClose={close} />
    ) : group ? (
      <ImageGroupViewer
        group={group}
        imageSource={
          source?.client === imageSource?.client && source?.worktreeId === imageSource?.worktreeId
            ? source
            : undefined
        }
        onStep={(index) => setShown({ imageGroup: { ...group, index }, source })}
        onClose={close}
      />
    ) : shown?.actionsFor ? (
      <MobileNativeChatMessageActionsSheet message={shown.actionsFor} onClose={close} />
    ) : shown?.link ? (
      <MobileLinkActionSheet url={shown.link} onClose={close} openInOrca={onOpenUrlInOrca} />
    ) : null
  }, [shown, setShown, imageSource, onOpenUrlInOrca])
  return (
    <MobileNativeChatRowOverlaysContext.Provider value={overlays}>
      <MarkdownLinkHandlerContext.Provider value={openLink}>
        <MobileNativeChatRewindContext.Provider value={rewind}>
          {children}
        </MobileNativeChatRewindContext.Provider>
      </MarkdownLinkHandlerContext.Provider>
      {opened}
      {dialog ? <MobileNativeChatRewindDialog dialog={dialog} onClose={closeRewind} /> : null}
    </MobileNativeChatRowOverlaysContext.Provider>
  )
}

function ImageGroupViewer({
  group: { images, index, hostUris },
  imageSource,
  onStep,
  onClose
}: {
  group: MobileNativeChatImageGroup
  imageSource?: MobileNativeChatImageSource
  onStep: (index: number) => void
  onClose: () => void
}) {
  const image = images[index]
  const path = image && 'path' in image ? image.path : undefined
  const cached = imageSource && path ? hostUris?.get(path) : undefined
  const paths = useMemo(() => (path && !cached ? [path] : []), [cached, path])
  const uris = useMobileNativeChatHostImages(imageSource, paths, true)
  if (!image) {
    return null
  }
  const uri = 'uri' in image ? image.uri : imageSource ? cached || uris?.get(image.path) : null
  return (
    <MobileImageViewer
      imageIndex={index}
      uri={uri ?? null}
      unavailable={uri === null}
      label={image.label}
      actions={MobileImageViewerActions}
      onPrevious={index > 0 ? () => onStep(index - 1) : images.length > 1 ? null : undefined}
      onNext={
        index < images.length - 1 ? () => onStep(index + 1) : images.length > 1 ? null : undefined
      }
      onClose={onClose}
    />
  )
}
