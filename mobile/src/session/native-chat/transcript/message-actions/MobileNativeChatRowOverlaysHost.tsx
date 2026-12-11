import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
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
import { sayMobileNativeChatRewind } from '../../history/mobile-native-chat-rewind-copy'
import { useMobileNativeChatRewindDialog } from './use-mobile-native-chat-rewind-dialog'
import { MobileNativeChatRewindDialog } from './MobileNativeChatRewindDialog'
import { mobileNativeChatReplyExcerpt } from './mobile-native-chat-reply-source'
import type { MobileNativeChatReplyTarget } from '../../composer/mobile-native-chat-composer-props'

export function MobileNativeChatRowOverlaysHost({
  conversation,
  imageSource,
  onOpenUrlInOrca,
  linkOpenMode,
  rewind,
  rewindUnavailable = null,
  replyAgent,
  onReply,
  replyComposerAvailable,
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
  replyAgent?: string
  onReply?: (target: MobileNativeChatReplyTarget) => void
  replyComposerAvailable?: RefObject<boolean>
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
    actionsFor?: { message: NativeChatMessage; rewindable?: true; replyable?: true }
    link?: string
  }>(conversation)
  const overlays = useMemo(
    () => ({
      openImage: (image: MobileNativeChatViewedImage) => setShown({ image }),
      openActions: (
        message: NativeChatMessage,
        via: 'longPress' | 'press' = 'longPress',
        options?: MobileNativeChatRowActionsOptions
      ) => {
        if (via === 'longPress') {
          triggerMediumImpact()
        }
        setShown({
          actionsFor: {
            message,
            rewindable: options?.rewindable,
            replyable: replyComposerAvailable?.current ? true : undefined
          }
        })
      },
      openRewind,
      imageSource
    }),
    [setShown, openRewind, imageSource, replyComposerAvailable]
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
    const message = shown?.actionsFor?.message
    const excerpt =
      onReply && shown?.actionsFor?.replyable && message
        ? mobileNativeChatReplyExcerpt(message)
        : ''
    return shown?.image ? (
      <MobileImageViewer {...shown.image} actions={MobileImageViewerActions} onClose={close} />
    ) : shown?.actionsFor ? (
      <MobileNativeChatMessageActionsSheet
        message={shown.actionsFor.message}
        rewindable={shown.actionsFor.rewindable}
        rewindUnavailableMessage={unavailableLine}
        onReply={
          onReply && message && excerpt
            ? () =>
                onReply({
                  messageId: message.id,
                  author: message.role === 'assistant' ? 'agent' : 'user',
                  agentLabel: replyAgent,
                  excerpt
                })
            : undefined
        }
        onClose={close}
      />
    ) : shown?.link ? (
      <MobileLinkActionSheet url={shown.link} onClose={close} openInOrca={onOpenUrlInOrca} />
    ) : null
  }, [shown, setShown, onOpenUrlInOrca, unavailableLine, onReply, replyAgent])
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
