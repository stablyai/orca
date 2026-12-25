// Anchored side popover for answering a bot's item directly from the Activity inbox without switching
// workspaces. Reuses BotItemView so quick replies, multi-step asks, comments, attachments, status and
// snooze behave identically to the bot's Home panel.
import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { ExternalLink, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { overlayFocusContains } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { BotItemView } from '@/components/bots/items/BotItemView'
import type { BotItemCommentBoxHandle } from '@/components/bots/items/use-bot-item-comment-box-handle'
import {
  canBotItemPaneTakeFocus,
  typeIntoBotItemComment
} from '@/components/bots/items/bot-item-comment-typing'
import { registerDictationInputOwner } from '@/components/dictation/dictation-insertion-target'
import { BotItemAnswerSentContext } from '@/components/bots/items/bot-item-answer-sent'
import { BotItemOfflineContext } from '@/components/bots/items/bot-item-offline-context'
import { BotItemLinkOpenedContext } from '@/components/bots/items/bot-item-link-opened'
import { ActivityItemLinkBotContext } from '@/components/native-chat/markdown/native-chat-markdown-item-links'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  activityPopoverCollisionPadding,
  readAppHeaderHeight
} from './activity-inbox-popover-bounds'

// Toasts and the dictation pill render outside the React tree, and item rows handle their own toggle/switch on click.
// Nested menus/dialogs/pickers inside BotItemView are React descendants, so Radix DismissableLayer keeps them open.
// Under Unreads, removing the anchor on pointerdown would move the pressed row before its click.
const KEEP_OPEN_OUTSIDE_SELECTOR =
  '[data-sonner-toaster], [data-dictation-pill], [data-activity-inbox-item-row], [data-activity-inbox-item-row-controls], [data-activity-inbox-scroll="unread"] [data-activity-inbox-key]'

const NESTED_HOVER_CARD_SELECTOR = '[data-slot="hover-card-content"][data-inside-popover]'

function eventTargetElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : target instanceof Node ? target.parentElement : null
}

function shouldIgnoreOutsideInteraction(target: EventTarget | null): boolean {
  const element = eventTargetElement(target)
  return element !== null && element.closest(KEEP_OPEN_OUTSIDE_SELECTOR) !== null
}

function isEmbeddedPageElement(target: EventTarget | null): target is HTMLElement {
  return (
    target instanceof HTMLElement && (target.tagName === 'WEBVIEW' || target.tagName === 'IFRAME')
  )
}

function isOwnedPopoverTarget(content: HTMLElement, target: EventTarget | null): boolean {
  if (target instanceof Node && content.contains(target)) {
    return true
  }
  const element = eventTargetElement(target)
  return (
    element !== null &&
    (overlayFocusContains(content, element) || element.closest(NESTED_HOVER_CARD_SELECTOR) !== null)
  )
}

export function ActivityInboxBotItemPopover({
  bot,
  item,
  open,
  canOpenInBot = true,
  onOpenChange,
  onOpenInBot,
  renderAnchor
}: {
  bot: Bot
  item: BotItem
  open: boolean
  canOpenInBot?: boolean
  onOpenChange: (open: boolean) => void
  onOpenInBot: () => void
  renderAnchor: (controlsId: string, anchorRef: React.Ref<HTMLDivElement>) => React.ReactNode
}): React.JSX.Element {
  const itemKey = `${bot.hostId}\0${bot.id}\0${item.uid}`
  const [goneKey, setGoneKey] = useState<string | null>(null)
  const onItemGone = useCallback(() => setGoneKey(itemKey), [itemKey])
  return (
    <ActivityInboxBotItemPopoverFrame
      bot={bot}
      itemTitle={item.title}
      open={open}
      canOpenInBot={canOpenInBot && goneKey !== itemKey}
      onOpenChange={onOpenChange}
      onOpenInBot={onOpenInBot}
      renderAnchor={renderAnchor}
    >
      {(commentRef) => (
        <BotItemView
          key={item.uid}
          bot={bot}
          uid={item.uid}
          listed={item}
          takeFocus={canBotItemPaneTakeFocus}
          commentRef={commentRef}
          onGone={onItemGone}
        />
      )}
    </ActivityInboxBotItemPopoverFrame>
  )
}

export function ActivityInboxBotItemPopoverFrame({
  bot,
  itemTitle,
  open,
  canOpenInBot = true,
  onOpenChange,
  onOpenInBot,
  renderAnchor,
  children
}: {
  bot: Bot
  itemTitle: string
  open: boolean
  canOpenInBot?: boolean
  onOpenChange: (open: boolean) => void
  onOpenInBot: () => void
  renderAnchor: (controlsId: string, anchorRef: React.Ref<HTMLDivElement>) => React.ReactNode
  children: (commentRef: React.RefObject<BotItemCommentBoxHandle | null>) => React.ReactNode
}): React.JSX.Element {
  const contentId = useId()
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const inboxRef = useRef<HTMLElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const paneRef = useRef<HTMLDivElement | null>(null)
  const commentRef = useRef<BotItemCommentBoxHandle | null>(null)
  // Radix fires onCloseAutoFocus in a setTimeout after unmount, so record inside-dismissal intent before closing.
  const dismissedFromInsideRef = useRef(false)
  const [headerHeight, setHeaderHeight] = useState(0)

  // Measured on open, before paint, so the popover never lands over the title bar.
  useLayoutEffect(() => {
    if (open) {
      inboxRef.current =
        anchorRef.current?.closest<HTMLElement>('[data-activity-inbox-scroll]') ?? null
      setHeaderHeight(readAppHeaderHeight(anchorRef.current))
    }
  }, [open])
  const collisionPadding = useMemo(
    () => activityPopoverCollisionPadding(headerHeight),
    [headerHeight]
  )

  const closeFromInside = useLatestHandler((): void => {
    dismissedFromInsideRef.current = true
    onOpenChange(false)
  })

  const closeFromOutside = useLatestHandler((): void => {
    dismissedFromInsideRef.current = false
    onOpenChange(false)
  })

  // Radix defers outside-press dismissal to click and skips it when propagation stops or focus enters a guest <webview>/<iframe>.
  useEffect(() => {
    if (!open) {
      return
    }
    const isBlockedByHigherModal = (content: HTMLElement): boolean =>
      content.style.pointerEvents === 'none'
    const onPointerDown = (event: PointerEvent): void => {
      const content = contentRef.current
      if (
        !content ||
        isBlockedByHigherModal(content) ||
        isOwnedPopoverTarget(content, event.target) ||
        shouldIgnoreOutsideInteraction(event.target)
      ) {
        return
      }
      closeFromOutside()
    }
    const dismissForEmbeddedPage = (target: EventTarget | null): void => {
      const content = contentRef.current
      if (
        !content ||
        isBlockedByHigherModal(content) ||
        !isEmbeddedPageElement(target) ||
        isOwnedPopoverTarget(content, target)
      ) {
        return
      }
      closeFromOutside()
    }
    const onFocusIn = (event: FocusEvent): void => {
      dismissForEmbeddedPage(event.target)
    }
    const onWindowBlur = (): void => {
      dismissForEmbeddedPage(document.activeElement)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('focusin', onFocusIn, true)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('focusin', onFocusIn, true)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [open, closeFromOutside])

  const openInBot = (): void => {
    dismissedFromInsideRef.current = false
    onOpenInBot()
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>{renderAnchor(contentId, anchorRef)}</PopoverAnchor>
      <PopoverContent
        ref={contentRef}
        id={contentId}
        aria-label={itemTitle}
        tone="panel"
        side="right"
        align="center"
        sideOffset={8}
        collisionPadding={collisionPadding}
        sticky="always"
        wheelScroll
        onOpenAutoFocus={(event) => {
          dismissedFromInsideRef.current = false
          event.preventDefault()
          paneRef.current?.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={(event) => {
          if (dismissedFromInsideRef.current) {
            dismissedFromInsideRef.current = false
            event.preventDefault()
            // Focus moved on (say to another row) before this deferred callback ran: leave it there.
            if (document.activeElement && document.activeElement !== document.body) {
              return
            }
            const row = anchorRef.current?.querySelector<HTMLButtonElement>(
              '[data-activity-inbox-row-button]'
            )
            const target = row ?? inboxRef.current
            target?.focus({ preventScroll: true })
          }
        }}
        onEscapeKeyDown={(event) => {
          if (commentRef.current?.holdsEscape(event.target)) {
            event.preventDefault()
            return
          }
          dismissedFromInsideRef.current = true
        }}
        onInteractOutside={(event) => {
          if (!shouldIgnoreOutsideInteraction(event.target)) {
            dismissedFromInsideRef.current = false
          }
        }}
        // onPointerDown above decides; Radix waits for the click, when the pressed button may be gone.
        onPointerDownOutside={(event) => event.preventDefault()}
        onFocusOutside={(event) => {
          if (shouldIgnoreOutsideInteraction(event.target)) {
            event.preventDefault()
          }
        }}
        className="flex h-[var(--radix-popover-content-available-height,calc(100vh-24px))] w-[min(600px,var(--radix-popover-content-available-width,600px))] min-w-[280px] flex-col [--bot-item-gutter:16px] [--bot-item-surface:var(--color-panel-surface)]"
      >
        <ActivityInboxBotItemPopoverPane
          bot={bot}
          paneRef={paneRef}
          commentRef={commentRef}
          canOpenInBot={canOpenInBot}
          onClose={closeFromInside}
          onOpenInBot={openInBot}
        >
          {children}
        </ActivityInboxBotItemPopoverPane>
      </PopoverContent>
    </Popover>
  )
}

function ActivityInboxBotItemPopoverPane({
  bot,
  paneRef,
  commentRef,
  canOpenInBot,
  onClose,
  onOpenInBot,
  children
}: {
  bot: Bot
  paneRef: React.RefObject<HTMLDivElement | null>
  commentRef: React.RefObject<BotItemCommentBoxHandle | null>
  canOpenInBot: boolean
  onClose: () => void
  onOpenInBot: () => void
  children: (commentRef: React.RefObject<BotItemCommentBoxHandle | null>) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotHostOffline(bot.hostId)
  const openShortcutHint =
    getShortcutPlatform() === 'darwin'
      ? t('activityInbox.openInBotMacHint', 'Open in bot (⌘-click)')
      : t('activityInbox.openInBotOtherHint', 'Open in bot (Ctrl-click)')

  useEffect(() => {
    const pane = paneRef.current
    return pane
      ? registerDictationInputOwner(pane, { focusInput: () => commentRef.current?.focus() })
      : undefined
  }, [paneRef, commentRef])

  return (
    <div
      ref={paneRef}
      data-bot-item-pane=""
      tabIndex={-1}
      className="@container/item-pane flex min-h-0 flex-1 flex-col outline-none"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') {
          typeIntoBotItemComment(event, paneRef.current, commentRef.current)
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-4 py-2">
        <BotAvatar bot={bot} className="size-4 shrink-0 rounded-full text-[9px]" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
          {bot.name}
        </span>
        {offline ? (
          <span className="shrink-0 rounded-sm border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {t('bots.offline', 'Offline')}
          </span>
        ) : null}
        {canOpenInBot ? (
          <Button variant="ghost-muted" size="xs" onClick={onOpenInBot} title={openShortcutHint}>
            <span>{t('activityInbox.openInBot', 'Open in bot')}</span>
            <ExternalLink className="size-3" aria-hidden />
          </Button>
        ) : null}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          onClick={onClose}
          aria-label={t('common.close', 'Close')}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Sending an answer or opening a link closes the popover and returns focus to its row when idle. */}
        <BotItemOfflineContext value={offline}>
          <BotItemAnswerSentContext value={onClose}>
            <BotItemLinkOpenedContext value={onClose}>
              <ActivityItemLinkBotContext value={bot}>
                {children(commentRef)}
              </ActivityItemLinkBotContext>
            </BotItemLinkOpenedContext>
          </BotItemAnswerSentContext>
        </BotItemOfflineContext>
      </div>
    </div>
  )
}
