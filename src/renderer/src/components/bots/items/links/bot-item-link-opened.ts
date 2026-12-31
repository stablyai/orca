import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type HTMLAttributes,
  type MouseEvent,
  type RefObject
} from 'react'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import type { LinkAction, LinkActionRequest } from '@/components/link-actions/link-action-request'
import {
  isTerminalLinkActionActivation,
  isTerminalLinkDirectActivation
} from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useAppStore } from '@/store'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { routeNativeChatHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import { resolveNativeChatFileLink } from '../../../native-chat/links/actions/native-chat-file-link'
import type { NativeChatFileLinkContext } from '../../../native-chat/links/actions/native-chat-file-link-context'
import { nativeChatPlainLinkClickBehavior } from '../../../native-chat/links/actions/native-chat-link-click-behavior'
import {
  useNativeChatLinkActionRequest,
  useNativeChatLinkActionRequestHost,
  useNativeChatLinkClick,
  type NativeChatLinkActionRequestHost
} from '../../../native-chat/links/actions/native-chat-link-click-context'
import {
  useNativeChatLinkActions,
  type NativeChatWebLinkSourceResolver
} from '../../../native-chat/links/actions/use-native-chat-link-actions'
import { handleBotItemFileLinkClick, type BotItemFileContext } from '../opening/bot-item-file-open'

/** Where the item floats (the Activity popover): called once a link inside it opens, so it closes. */
export const BotItemLinkOpenedContext = createContext<(() => void) | null>(null)

export function useBotItemLinkOpened(): (() => void) | null {
  return useContext(BotItemLinkOpenedContext)
}

/** Opens a web chip/row through the item view's link handler, falling back to system browser. */
export function useOpenWeb(): (url: string, event: MouseEvent<HTMLElement>) => void {
  const onLinkClick = useNativeChatLinkClick()
  const onLinkOpened = useBotItemLinkOpened()
  return (url, event) => {
    if (!onLinkClick) {
      if (openAppHttpLink(url, { event }) !== 'none') {
        onLinkOpened?.()
      }
      return
    }
    onLinkClick(event, url)
    if (
      !event.defaultPrevented &&
      openAppHttpLink(url, { event, destination: 'system' }) !== 'none'
    ) {
      onLinkOpened?.()
    }
  }
}

export function useOpenBotItemFile(
  fileContext: BotItemFileContext | undefined
): (path: string, event: MouseEvent<HTMLElement>) => void {
  const linkActionHost = useNativeChatLinkActionRequest()
  const onLinkOpened = useBotItemLinkOpened()
  return (path, event) => {
    if (fileContext && handleBotItemFileLinkClick(path, fileContext, event, linkActionHost)) {
      onLinkOpened?.()
    }
  }
}

function withLinkOpened(action: LinkAction, onLinkOpened: () => void): LinkAction {
  return {
    ...action,
    run: () => {
      const result = action.run()
      onLinkOpened()
      return result
    }
  }
}

function withBotItemLinkActionOpened(
  request: LinkActionRequest | null,
  onLinkOpened: (() => void) | null
): LinkActionRequest | null {
  if (!request || !onLinkOpened) {
    return request
  }
  return {
    ...request,
    primary: withLinkOpened(request.primary, onLinkOpened),
    ...(request.alternate ? { alternate: withLinkOpened(request.alternate, onLinkOpened) } : {}),
    ...(request.secondaryActions
      ? {
          secondaryActions: request.secondaryActions.map((action) =>
            withLinkOpened(action, onLinkOpened)
          )
        }
      : {})
  }
}

function isMacContextMenuClick(event: Pick<MouseEvent, 'ctrlKey' | 'metaKey'>): boolean {
  return event.ctrlKey && !event.metaKey && getShortcutPlatform() === 'darwin'
}

function isNativeAnchorNavigation(event: MouseEvent<HTMLElement>): boolean {
  return (
    event.currentTarget instanceof HTMLAnchorElement &&
    !event.defaultPrevented &&
    (event.button === 0 || event.button === 1) &&
    !event.altKey &&
    !isMacContextMenuClick(event)
  )
}

/** Whether a click routed through `useNativeChatLinkClick` opened directly rather than opening the
 *  link-action chooser or doing nothing. `'defer'` lets a default `<a target="_blank">` navigate first. */
function botItemDirectLinkOpen(
  event: MouseEvent<HTMLElement>,
  href: string | undefined,
  fileLinkContext: NativeChatFileLinkContext | null
): 'immediate' | 'defer' | 'none' {
  if (event.button !== 0 && event.button !== 1) {
    return 'none'
  }
  const route = routeNativeChatHref(href)
  if (route.kind === 'file') {
    if (!fileLinkContext) {
      return 'none'
    }
    const behavior = isTerminalLinkActionActivation(event)
      ? nativeChatPlainLinkClickBehavior(useAppStore.getState().settings)
      : 'open'
    if (behavior !== 'open') {
      return 'none'
    }
    return resolveNativeChatFileLink(href, fileLinkContext) ? 'immediate' : 'none'
  }
  if (route.kind !== 'web') {
    return 'none'
  }
  if (/^mailto:/i.test(route.url)) {
    if (event.defaultPrevented) {
      const actions =
        isTerminalLinkActionActivation(event) &&
        nativeChatPlainLinkClickBehavior(useAppStore.getState().settings) === 'actions'
      return actions ? 'none' : 'immediate'
    }
    return isWebClientLocation() && isNativeAnchorNavigation(event) ? 'defer' : 'none'
  }
  if (/^https?:/i.test(route.url)) {
    if (isTerminalLinkDirectActivation(event)) {
      return 'immediate'
    }
    if (isTerminalLinkActionActivation(event)) {
      const behavior = nativeChatPlainLinkClickBehavior(useAppStore.getState().settings)
      if (behavior === 'open') {
        return 'immediate'
      }
      if (behavior === 'actions') {
        return 'none'
      }
      return isNativeAnchorNavigation(event) ? 'defer' : 'none'
    }
  }
  return isNativeAnchorNavigation(event) ? 'defer' : 'none'
}

const ITEM_LINK_SELECTOR = 'a[role="link"]:not([href])'

/** Wires an item view's link actions and notifies `BotItemLinkOpenedContext` whenever a link opens. */
export function useBotItemLinkHost(
  fileLinkContext: NativeChatFileLinkContext | null,
  paneRef: RefObject<HTMLElement | null>,
  itemId: string,
  hostId: ExecutionHostId,
  resolveWebLinkSource?: NativeChatWebLinkSourceResolver
): {
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
  review: ReturnType<typeof useNativeChatLinkActions>['review']
  linkActionHost: NativeChatLinkActionRequestHost
  linkActionRequest: LinkActionRequest | null
  closeLinkActions: (dismissed?: LinkActionRequest) => void
  onOpenSettings: (() => void) | undefined
  paneProps: Pick<
    HTMLAttributes<HTMLDivElement>,
    'onClickCapture' | 'onAuxClickCapture' | 'onClick' | 'onKeyDown'
  >
} {
  const {
    review: rawReview,
    onLinkClick: baseOnLinkClick,
    linkActionRequest: rawLinkActionRequest,
    requestLinkActions,
    closeLinkActions: baseCloseLinkActions
  } = useNativeChatLinkActions(fileLinkContext, paneRef, {
    sessionId: itemId,
    hostId,
    reviewEnabled: true,
    isVisible: true,
    resolveWebLinkSource
  })
  const linkActionHost = useNativeChatLinkActionRequestHost(requestLinkActions, paneRef)
  const onLinkOpened = useBotItemLinkOpened()
  const hasLinkOpened = onLinkOpened !== null
  const notifyLinkOpened = useLatestHandler(() => onLinkOpened?.())
  const review = useMemo(() => {
    if (!rawReview?.browserActions || !hasLinkOpened) {
      return rawReview
    }
    return {
      ...rawReview,
      browserActions: rawReview.browserActions.map((action) =>
        withLinkOpened(action, notifyLinkOpened)
      )
    }
  }, [rawReview, hasLinkOpened, notifyLinkOpened])
  const linkActionRequest = useMemo(
    () =>
      withBotItemLinkActionOpened(rawLinkActionRequest, hasLinkOpened ? notifyLinkOpened : null),
    [rawLinkActionRequest, hasLinkOpened, notifyLinkOpened]
  )
  const closeLinkActions = useCallback(
    (dismissed?: LinkActionRequest) => {
      baseCloseLinkActions(
        dismissed && dismissed === linkActionRequest
          ? (rawLinkActionRequest ?? undefined)
          : dismissed
      )
    },
    [baseCloseLinkActions, linkActionRequest, rawLinkActionRequest]
  )
  const onLinkClick = useMemo<CommentMarkdownLinkClickHandler | undefined>(() => {
    if (!baseOnLinkClick || !hasLinkOpened) {
      return baseOnLinkClick
    }
    return (event, href) => {
      baseOnLinkClick(event, href)
      const mode = botItemDirectLinkOpen(event, href, fileLinkContext)
      if (mode === 'immediate') {
        notifyLinkOpened()
      } else if (mode === 'defer') {
        queueMicrotask(notifyLinkOpened)
      }
    }
  }, [baseOnLinkClick, fileLinkContext, hasLinkOpened, notifyLinkOpened])
  const paneProps = useMemo<
    Pick<
      HTMLAttributes<HTMLDivElement>,
      'onClickCapture' | 'onAuxClickCapture' | 'onClick' | 'onKeyDown'
    >
  >(() => {
    if (!hasLinkOpened) {
      return {}
    }
    return {
      onClickCapture: baseOnLinkClick
        ? undefined
        : (event) => {
            if (
              event.button !== 0 ||
              event.altKey ||
              isMacContextMenuClick(event) ||
              !(event.target instanceof Element)
            ) {
              return
            }
            if (event.target.closest('button')) {
              return
            }
            const anchor = event.target.closest('a[href]')
            if (anchor && routeNativeChatHref(anchor.getAttribute('href')).kind === 'web') {
              queueMicrotask(notifyLinkOpened)
            }
          },
      onAuxClickCapture: (event) => {
        if (event.button !== 1 || event.altKey || !(event.target instanceof Element)) {
          return
        }
        if (!baseOnLinkClick) {
          const anchor = event.target.closest('a[href]')
          if (anchor && routeNativeChatHref(anchor.getAttribute('href')).kind === 'web') {
            queueMicrotask(notifyLinkOpened)
            return
          }
        }
        const linkedImage = event.target.closest('[data-native-chat-link-href]')
        const href = linkedImage?.getAttribute('data-native-chat-link-href')
        if (href && /^https?:/i.test(href)) {
          queueMicrotask(notifyLinkOpened)
        }
      },
      onClick: (event) => {
        if (
          event.button === 0 &&
          !event.altKey &&
          event.target instanceof Element &&
          event.target.closest(ITEM_LINK_SELECTOR)
        ) {
          notifyLinkOpened()
        }
      },
      onKeyDown: (event) => {
        if (
          event.key === 'Enter' &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          event.target instanceof Element &&
          event.target.closest(ITEM_LINK_SELECTOR)
        ) {
          notifyLinkOpened()
        }
      }
    }
  }, [hasLinkOpened, baseOnLinkClick, notifyLinkOpened])

  return {
    review,
    onLinkClick,
    linkActionHost,
    linkActionRequest,
    closeLinkActions,
    onOpenSettings: hasLinkOpened ? notifyLinkOpened : undefined,
    paneProps
  }
}
