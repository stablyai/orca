// Unified link routing for linked inline Bot Item images and fallback/collapsed image chips:
// respects link-click preferences, Shift modifier destination overrides, and the item's own
// source workspace without falling back to an unrelated active workspace browser.
import type { MouseEvent } from 'react'
import { routeNativeChatHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import {
  buildHttpLinkActions,
  httpLinkDirectClickDestination,
  type HttpLinkActionDestinations,
  type HttpLinkDestination
} from '@/lib/browser/navigation/http-link-destinations'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import {
  isTerminalLinkActionActivation,
  isTerminalLinkDirectActivation
} from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { NativeChatLinkActionRequestHost } from '@/components/native-chat/links/actions/native-chat-link-click-context'
import type { NativeChatFileLinkContext } from '@/components/native-chat/links/actions/native-chat-file-link-context'
import { nativeChatPlainLinkClickBehavior } from '@/components/native-chat/links/actions/native-chat-link-click-behavior'
import { resolveNativeChatHttpLinkRouting } from '@/components/native-chat/links/actions/native-chat-link-target-actions'
import {
  openNativeChatWebLink,
  type NativeChatWebLinkDeps
} from '@/components/native-chat/links/actions/native-chat-web-link-actions'
import {
  nativeChatTranscriptFileLinkContext,
  type NativeChatMarkdownImageOwner
} from '@/components/native-chat/media/images/native-chat-markdown-image-owner'

export type BotItemLinkedImageSurface = 'tile' | 'chip'
export type BotItemLinkedImageInteraction = 'click' | 'auxclick'

export type BotItemLinkedImageGestureEvent = Pick<
  MouseEvent<HTMLElement>,
  'altKey' | 'button' | 'ctrlKey' | 'metaKey' | 'shiftKey'
>

export type BotItemLinkedImageClickEvent = BotItemLinkedImageGestureEvent & {
  detail: number
  clientX: number
  clientY: number
  currentTarget: Pick<HTMLElement, 'getBoundingClientRect' | 'isConnected' | 'focus'>
  preventDefault: () => void
  stopPropagation: () => void
}

export type BotItemLinkedImageAction =
  | { kind: 'ignore' }
  | { kind: 'delegate-link-click'; href: string }
  | {
      kind: 'request-web-actions'
      url: string
      worktreeId: string | null
      source?: Pick<
        NativeChatWebLinkDeps,
        'worktreeId' | 'sourceTabId' | 'sourceOwner' | 'openWebInOwnerWindow'
      >
      destinations: HttpLinkActionDestinations
    }
  | {
      kind: 'open-native-chat-web'
      url: string
      source: Pick<
        NativeChatWebLinkDeps,
        'worktreeId' | 'sourceTabId' | 'sourceOwner' | 'openWebInOwnerWindow'
      >
      destination: HttpLinkDestination
    }
  | {
      kind: 'open-app-http'
      url: string
      worktreeId: string
      shiftKey: boolean
    }
  | {
      kind: 'open-system-http'
      url: string
    }

const HTTP_URL_PROTOCOL = /^https?:\/\//i

function isHttpWebHref(href: string): string | null {
  const route = routeNativeChatHref(href)
  return route.kind === 'web' && HTTP_URL_PROTOCOL.test(route.url) ? route.url : null
}

function isWslMovedOwner(owner: NativeChatMarkdownImageOwner | null): boolean {
  return Boolean(owner?.movedFiles || owner?.fileLinkContext?.wslMove)
}

export function resolveBotItemWebLinkContext(
  owner: NativeChatMarkdownImageOwner | null
): NativeChatFileLinkContext | null {
  const transcript = nativeChatTranscriptFileLinkContext(owner)
  if (transcript?.wslMove) {
    return null
  }
  if (transcript) {
    return transcript
  }
  return owner?.fileLinkContext && !owner.fileLinkContext.wslMove ? owner.fileLinkContext : null
}

export function resolveBotItemFallbackWorktreeId(
  owner: NativeChatMarkdownImageOwner | null
): string | null {
  if (isWslMovedOwner(owner)) {
    return null
  }
  return owner?.fileLinkContext?.worktreeId ?? owner?.runtimeContext?.worktreeId ?? null
}

function resolveDirectWebAction(
  url: string,
  shiftKey: boolean,
  owner: NativeChatMarkdownImageOwner | null,
  state: AppState
): BotItemLinkedImageAction {
  const webLinkContext = resolveBotItemWebLinkContext(owner)
  if (webLinkContext) {
    const source = webLinkContext.resolveWebLinkSource?.(state) ?? webLinkContext
    const { sourceOwner, destinations } = resolveNativeChatHttpLinkRouting(
      state,
      source.worktreeId,
      url
    )
    return {
      kind: 'open-native-chat-web',
      url,
      source: {
        worktreeId: source.worktreeId,
        sourceTabId: source.sourceTabId,
        sourceOwner,
        openWebInOwnerWindow: source.openWebInOwnerWindow
      },
      destination: httpLinkDirectClickDestination(destinations, shiftKey)
    }
  }
  const fallbackWorktreeId = resolveBotItemFallbackWorktreeId(owner)
  if (fallbackWorktreeId) {
    return { kind: 'open-app-http', url, worktreeId: fallbackWorktreeId, shiftKey }
  }
  return { kind: 'open-system-http', url }
}

function resolveFallbackWebActionsPopover(
  url: string,
  owner: NativeChatMarkdownImageOwner | null,
  state: AppState
): Extract<BotItemLinkedImageAction, { kind: 'request-web-actions' }> {
  const webLinkContext = resolveBotItemWebLinkContext(owner)
  if (webLinkContext) {
    const source = webLinkContext.resolveWebLinkSource?.(state) ?? webLinkContext
    const { sourceOwner, destinations } = resolveNativeChatHttpLinkRouting(
      state,
      source.worktreeId,
      url
    )
    return {
      kind: 'request-web-actions',
      url,
      worktreeId: source.worktreeId,
      source: {
        worktreeId: source.worktreeId,
        sourceTabId: source.sourceTabId,
        sourceOwner,
        openWebInOwnerWindow: source.openWebInOwnerWindow
      },
      destinations
    }
  }
  const fallbackWorktreeId = resolveBotItemFallbackWorktreeId(owner)
  if (fallbackWorktreeId) {
    const { destinations } = resolveNativeChatHttpLinkRouting(state, fallbackWorktreeId, url)
    return { kind: 'request-web-actions', url, worktreeId: fallbackWorktreeId, destinations }
  }
  return { kind: 'request-web-actions', url, worktreeId: null, destinations: { primary: 'system' } }
}

export function isBotItemLinkedImageInteractive(
  href: string | undefined,
  hasOnLinkClick: boolean
): boolean {
  const linkedHref = href?.trim()
  if (!linkedHref) {
    return false
  }
  return hasOnLinkClick || isHttpWebHref(linkedHref) !== null
}

/** Resolves the exact action for a click or middle-click on a linked inline image tile or chip. */
export function resolveBotItemLinkedImageAction({
  href,
  surface,
  interaction,
  event,
  hasOnLinkClick,
  hasLinkActionHost,
  owner,
  state
}: {
  href: string | undefined
  surface: BotItemLinkedImageSurface
  interaction: BotItemLinkedImageInteraction
  event: BotItemLinkedImageGestureEvent
  hasOnLinkClick: boolean
  hasLinkActionHost: boolean
  owner: NativeChatMarkdownImageOwner | null
  state: AppState
}): BotItemLinkedImageAction {
  const linkedHref = href?.trim()
  if (!linkedHref) {
    return { kind: 'ignore' }
  }
  const webUrl = isHttpWebHref(linkedHref)
  if (!webUrl && !hasOnLinkClick) {
    return { kind: 'ignore' }
  }

  if (interaction === 'auxclick') {
    if (event.button !== 1 || event.altKey) {
      return { kind: 'ignore' }
    }
    if (webUrl) {
      return resolveDirectWebAction(webUrl, event.shiftKey, owner, state)
    }
    return { kind: 'delegate-link-click', href: linkedHref }
  }

  const direct = isTerminalLinkDirectActivation(event)
  const action = isTerminalLinkActionActivation(event)
  const canDelegateClick = hasOnLinkClick && !(webUrl !== null && isWslMovedOwner(owner))

  if (surface === 'tile') {
    if (!direct) {
      return { kind: 'ignore' }
    }
    if (canDelegateClick) {
      return { kind: 'delegate-link-click', href: linkedHref }
    }
    return webUrl
      ? resolveDirectWebAction(webUrl, event.shiftKey, owner, state)
      : { kind: 'ignore' }
  }

  if (!direct && !action) {
    return { kind: 'ignore' }
  }
  if (canDelegateClick) {
    return { kind: 'delegate-link-click', href: linkedHref }
  }
  if (!webUrl) {
    return { kind: 'ignore' }
  }
  if (direct) {
    return resolveDirectWebAction(webUrl, event.shiftKey, owner, state)
  }
  const plainClickBehavior = nativeChatPlainLinkClickBehavior(state.settings)
  if (plainClickBehavior === 'none') {
    return { kind: 'ignore' }
  }
  if (plainClickBehavior === 'actions' && hasLinkActionHost) {
    return resolveFallbackWebActionsPopover(webUrl, owner, state)
  }
  return resolveDirectWebAction(webUrl, false, owner, state)
}

/** Runs the resolved linked-image interaction against the DOM event and Orca link openers. */
export function runBotItemLinkedImageInteraction<
  TEvent extends BotItemLinkedImageClickEvent = MouseEvent<HTMLElement>
>({
  href,
  surface,
  interaction,
  event,
  onLinkClick,
  linkActionHost,
  owner,
  onLinkOpened
}: {
  href: string | undefined
  surface: BotItemLinkedImageSurface
  interaction: BotItemLinkedImageInteraction
  event: TEvent
  onLinkClick: ((event: TEvent, href: string | undefined) => void) | undefined
  linkActionHost: NativeChatLinkActionRequestHost | null
  owner: NativeChatMarkdownImageOwner | null
  onLinkOpened?: (() => void) | null
}): void {
  const resolved = resolveBotItemLinkedImageAction({
    href,
    surface,
    interaction,
    event,
    hasOnLinkClick: Boolean(onLinkClick),
    hasLinkActionHost: linkActionHost !== null,
    owner,
    state: useAppStore.getState()
  })
  if (resolved.kind === 'ignore') {
    return
  }
  event.stopPropagation()
  if (resolved.kind === 'delegate-link-click') {
    onLinkClick?.(event, resolved.href)
    return
  }
  event.preventDefault()
  if (resolved.kind === 'request-web-actions') {
    if (!linkActionHost) {
      return
    }
    const anchor = event.currentTarget
    const keyboardAnchor = event.detail === 0 ? anchor.getBoundingClientRect() : null
    const open = (destination: HttpLinkDestination | undefined): void => {
      if (resolved.source) {
        openNativeChatWebLink(resolved.url, resolved.source, destination)
        return
      }
      if (!resolved.worktreeId) {
        void openSystemHttpLink(resolved.url)
        return
      }
      openAppHttpLink(resolved.url, {
        worktreeId: resolved.worktreeId,
        ...(destination ? { destination } : {})
      })
    }
    linkActionHost.request({
      anchorX: keyboardAnchor?.left ?? event.clientX,
      anchorY: keyboardAnchor?.bottom ?? event.clientY,
      destination: resolved.url,
      kind: 'url',
      restoreFocus: () =>
        (anchor.isConnected ? anchor : linkActionHost.rootRef.current)?.focus({
          preventScroll: true
        }),
      ...buildHttpLinkActions(resolved.destinations, open)
    })
    return
  }
  if (resolved.kind === 'open-native-chat-web') {
    openNativeChatWebLink(resolved.url, resolved.source, resolved.destination)
    if (interaction === 'click') {
      onLinkOpened?.()
    }
    return
  }
  if (resolved.kind === 'open-app-http') {
    const result = openAppHttpLink(resolved.url, {
      worktreeId: resolved.worktreeId,
      ...(resolved.shiftKey ? { event: { shiftKey: true, metaKey: true, ctrlKey: true } } : {})
    })
    if (interaction === 'click' && result !== 'none') {
      onLinkOpened?.()
    }
    return
  }
  void openSystemHttpLink(resolved.url)
  if (interaction === 'click') {
    onLinkOpened?.()
  }
}
