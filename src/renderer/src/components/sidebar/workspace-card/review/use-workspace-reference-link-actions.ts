import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import type { LinkAction, LinkActionRequest } from '@/components/link-actions/link-action-request'
import { handleNativeChatWebLink } from '@/components/native-chat/links/actions/native-chat-web-link-actions'
import { resolveNativeChatHttpLinkRouting } from '@/components/native-chat/links/actions/native-chat-link-target-actions'
import { nativeChatPlainLinkClickBehavior } from '@/components/native-chat/links/actions/native-chat-link-click-behavior'
import { isTerminalLinkDirectActivation } from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import { httpLinkDirectClickDestination } from '@/lib/browser/navigation/http-link-destinations'
import { useAppStore } from '@/store'
import {
  httpLinkModeForLink,
  plainClickDestinationsFor,
  usesHttpLinkMode
} from '@/lib/links/preferences/http-link-mode'
import {
  restoreLinkActionFocus,
  type WorktreeCardDetailsHoverControl
} from '../details/worktree-card-details-hover-state'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function useWorkspaceReferenceLinkActions(
  workspaceId: string | undefined,
  {
    closeHover,
    handleLinkActionsOpenChange,
    holdOpenUntilRefocus,
    focusInvoker,
    focusListAfterChooserTeardown,
    getInvoker
  }: WorktreeCardDetailsHoverControl
) {
  const [linkActionRequest, setLinkActionRequest] = useState<LinkActionRequest | null>(null)
  const displayed = useRef<LinkActionRequest | null>(null)
  const chooserRef = useRef<HTMLDivElement>(null)
  const discovery = linkActionRequest?.discovery
  useLayoutEffect(() => discovery?.dispose, [discovery])
  // Why: the owning row can unmount (deleted, re-keyed, filtered out) with its chooser still
  // focused. Layout cleanup runs before React removes the chooser, so focus is still inside it.
  useLayoutEffect(
    () => () => focusListAfterChooserTeardown(chooserRef.current),
    [focusListAfterChooserTeardown]
  )
  const closeLinkActions = (dismissed?: LinkActionRequest): void => {
    if (
      dismissed &&
      displayed.current !== dismissed &&
      (!dismissed.discovery || displayed.current?.discovery !== dismissed.discovery)
    ) {
      return
    }
    displayed.current = null
    setLinkActionRequest(null)
    handleLinkActionsOpenChange(false)
  }
  const closeHoverUnlessInside = (event: Event): void => {
    if (
      !(event.target instanceof Element) ||
      !event.target.closest('[data-slot="hover-card-content"]')
    ) {
      closeHover()
    }
  }
  // Why: only an Orca-browser open moves the user elsewhere in the app; a
  // system-browser open should leave the card where it was.
  const closeHoverOnInternalRun = (action: LinkAction): LinkAction => ({
    ...action,
    run: (choice) => {
      if (action.external) {
        holdOpenUntilRefocus()
      } else {
        closeHover()
      }
      return action.run(choice)
    }
  })
  const onOpenLink = (url: string, event: MouseEvent): void => {
    if (!workspaceId) {
      event.preventDefault()
      event.stopPropagation()
      holdOpenUntilRefocus()
      openAppHttpLink(url, { event })
      return
    }
    const state = useAppStore.getState()
    const anchor = event.currentTarget
    const anchorHref = anchor.getAttribute('href')
    // Desktop follows the link mode (no Remember row here); the web keeps its own resolver.
    const routed = resolveNativeChatHttpLinkRouting(state, workspaceId, url)
    const desktopMode = usesHttpLinkMode()
      ? httpLinkModeForLink(state.settings, routed.destinations)
      : null
    const routing = desktopMode
      ? {
          ...routed,
          destinations: plainClickDestinationsFor(routed.destinations)
        }
      : routed
    const plainClickBehavior = desktopMode
      ? undefined
      : nativeChatPlainLinkClickBehavior(state.settings)
    const disposition = handleNativeChatWebLink(event, url, {
      worktreeId: workspaceId,
      ...routing,
      actionsEnabled: desktopMode ? desktopMode === 'ask' : plainClickBehavior === 'actions',
      ...(plainClickBehavior ? { plainClickBehavior } : {}),
      ...(desktopMode && anchor instanceof HTMLElement
        ? {
            discoveryHost: {
              event: event.nativeEvent,
              anchor,
              scrollAnchor: getInvoker(),
              close: closeLinkActions,
              onOutside: closeHoverUnlessInside,
              currentRoute: () =>
                resolveNativeChatHttpLinkRouting(useAppStore.getState(), workspaceId, url)
            }
          }
        : {}),
      restoreFocus: () => restoreLinkActionFocus(anchor, anchorHref, focusInvoker),
      request: (request) => {
        handleLinkActionsOpenChange(true)
        const displayedRequest = {
          ...request,
          primary: closeHoverOnInternalRun(request.primary),
          alternate: request.alternate && closeHoverOnInternalRun(request.alternate),
          secondaryActions: request.secondaryActions?.map(closeHoverOnInternalRun)
        }
        displayed.current = displayedRequest
        setLinkActionRequest(displayedRequest)
      }
    })
    if (disposition === 'chooser') {
      return
    }
    const destination =
      disposition === 'unhandled'
        ? 'system'
        : isTerminalLinkDirectActivation(event)
          ? httpLinkDirectClickDestination(routing.destinations, event.shiftKey)
          : routing.destinations.primary
    if (destination === 'system') {
      holdOpenUntilRefocus()
    } else {
      closeHover()
    }
  }
  const linkActionPopoverProps = {
    request: linkActionRequest,
    contentRef: chooserRef,
    onClose: closeLinkActions,
    // Why: a click on the card itself only dismisses the chooser; anywhere else dismisses both.
    onPointerDownOutside: closeHoverUnlessInside,
    onOpenSettings: closeHover
  }
  // Why: middle-click takes the anchor's native target=_blank path to the system browser.
  const onAuxClickCapture = (event: MouseEvent): void => {
    if (event.button === 1 && event.target instanceof Element && event.target.closest('a[href]')) {
      holdOpenUntilRefocus()
    }
  }
  return { linkActionPopoverProps, onOpenLink, onAuxClickCapture }
}
