import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import {
  isTerminalLinkActionActivation,
  isTerminalLinkDirectActivation
} from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import type { TerminalLinkClickBehavior } from '@/components/terminal-pane/links/gestures/terminal-link-click-behavior'
import {
  buildHttpLinkActions,
  httpLinkDirectClickDestination,
  openRoutedHttpLink,
  type HttpLinkActionDestinations,
  type HttpLinkDestination
} from '@/lib/browser/navigation/http-link-destinations'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'

export type NativeChatWebLinkDeps = {
  worktreeId: string
  sourceTabId?: string | null
  sourceOwner: HttpLinkSourceOwner
  openWebInOwnerWindow?: NativeChatFileLinkContext['openWebInOwnerWindow']
  destinations: HttpLinkActionDestinations
  inApp?: boolean
  /** Off: a plain click opens the routed destination outright, as it did before actions existed. */
  actionsEnabled: boolean
  plainClickBehavior?: TerminalLinkClickBehavior
  restoreFocus: () => void
  request: (request: LinkActionRequest) => void
}

type ChatLinkMouseEvent = Pick<
  MouseEvent,
  'altKey' | 'clientX' | 'clientY' | 'ctrlKey' | 'metaKey' | 'shiftKey'
> & {
  detail?: number
  currentTarget?: Pick<HTMLElement, 'getBoundingClientRect'>
  button?: number
  preventDefault: () => void
}

export function openNativeChatWebLink(
  url: string,
  deps: Pick<
    NativeChatWebLinkDeps,
    'worktreeId' | 'sourceOwner' | 'sourceTabId' | 'openWebInOwnerWindow'
  >,
  destination: HttpLinkDestination | undefined,
  openInSourceGroup = false,
  background?: boolean
): void {
  if (
    destination === 'orca' &&
    !openInSourceGroup &&
    deps.openWebInOwnerWindow?.(url, background)
  ) {
    beginLinkOpenRequest()
    return
  }
  openRoutedHttpLink(url, {
    worktreeId: deps.worktreeId,
    ...(deps.sourceTabId ? { sourceTabId: deps.sourceTabId } : {}),
    ...(openInSourceGroup ? { openInSourceGroup: true } : {}),
    sourceOwner: deps.sourceOwner,
    ...(background !== undefined ? { background } : {}),
    modifierHeld: false,
    ...(destination ? { forceDestination: destination } : {})
  })
}

/** Returns true when the click was consumed; false leaves the anchor's default. */
export function handleNativeChatWebLink(
  event: ChatLinkMouseEvent,
  url: string,
  deps: NativeChatWebLinkDeps
): boolean {
  if (!/^https?:\/\//i.test(url)) {
    return false
  }
  const open = (destination: HttpLinkDestination | undefined): void =>
    openNativeChatWebLink(url, deps, destination)

  if (isTerminalLinkDirectActivation(event)) {
    event.preventDefault()
    if (deps.inApp && !event.shiftKey) {
      openNativeChatWebLink(url, deps, 'orca', false, true)
    } else {
      open(httpLinkDirectClickDestination(deps.destinations, event.shiftKey))
    }
    return true
  }
  if (!isTerminalLinkActionActivation(event)) {
    return false
  }

  if (!deps.actionsEnabled) {
    if (deps.plainClickBehavior === 'none') {
      return false
    }
    event.preventDefault()
    open(deps.destinations.primary)
    return true
  }
  event.preventDefault()
  const keyboardAnchor = event.detail === 0 ? event.currentTarget?.getBoundingClientRect() : null
  deps.request({
    anchorX: keyboardAnchor?.left ?? event.clientX,
    anchorY: keyboardAnchor?.bottom ?? event.clientY,
    destination: url,
    kind: 'url',
    restoreFocus: deps.restoreFocus,
    ...buildHttpLinkActions(deps.destinations, open, {
      ...deps,
      url,
      openInSourceGroup: () => openNativeChatWebLink(url, deps, 'orca', true)
    })
  })
  return true
}
