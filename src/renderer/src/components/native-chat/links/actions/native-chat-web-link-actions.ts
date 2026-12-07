import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import {
  domLinkDiscoveryTrigger,
  linkDiscoveryContext,
  showLinkDiscovery,
  type LinkDiscoveryRoute
} from '@/components/link-actions/link-discovery-request'
// Chat shares the terminal's link-click vocabulary: plain click asks, modifier click opens.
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
  type HttpLinkDestination,
  type LinkActionContext
} from '@/lib/browser/navigation/http-link-destinations'
import type {
  HttpLinkAdmission,
  HttpLinkSourceOwner
} from '@/lib/browser/navigation/http-link-routing'
import { captureLinkActionContext } from '@/lib/links/preferences/link-action-context'
import {
  canRememberLinkChoice,
  rememberOnAdmission
} from '@/lib/links/preferences/link-remember-choice'
import type { HttpLinkMode } from '@/lib/links/preferences/http-link-mode'

export type NativeChatWebLinkDeps = {
  worktreeId: string
  sourceTabId?: string | null
  sourceOwner: HttpLinkSourceOwner
  destinations: HttpLinkActionDestinations
  /** Off: a plain click opens the routed destination outright, as it did before actions existed. */
  actionsEnabled: boolean
  plainClickBehavior?: TerminalLinkClickBehavior
  /** Chat transcripts on desktop: chooser actions keep their click capture and may offer Remember. */
  rememberHost?: { mode: HttpLinkMode }
  discoveryHost?: {
    event: MouseEvent
    anchor: HTMLElement
    scrollAnchor?: HTMLElement | null
    currentRoute: () => LinkDiscoveryRoute | null
    close: (request: LinkActionRequest) => void
    onOutside?: (event: PointerEvent) => void
  }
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
  deps: Pick<NativeChatWebLinkDeps, 'worktreeId' | 'sourceOwner' | 'sourceTabId'> & {
    actionContext?: LinkActionContext
    onAdmission?: (outcome: HttpLinkAdmission) => void
    isSourceCurrent?: () => boolean
  },
  destination: HttpLinkDestination | undefined,
  openInSourceGroup = false
): void {
  openRoutedHttpLink(url, {
    worktreeId: deps.worktreeId,
    ...(deps.sourceTabId ? { sourceTabId: deps.sourceTabId } : {}),
    ...(openInSourceGroup ? { openInSourceGroup: true } : {}),
    sourceOwner: deps.sourceOwner,
    modifierHeld: false,
    ...(destination ? { forceDestination: destination } : {}),
    ...(deps.actionContext ? { actionContext: deps.actionContext } : {}),
    ...(deps.isSourceCurrent ? { isSourceCurrent: deps.isSourceCurrent } : {}),
    ...(deps.onAdmission ? { onAdmission: deps.onAdmission } : {})
  })
}

export function handleNativeChatWebLink(
  event: ChatLinkMouseEvent,
  url: string,
  deps: NativeChatWebLinkDeps
): 'unhandled' | 'opened' | 'chooser' {
  const open = (destination: HttpLinkDestination | undefined): void =>
    openNativeChatWebLink(url, deps, destination)

  if (isTerminalLinkDirectActivation(event)) {
    event.preventDefault()
    open(httpLinkDirectClickDestination(deps.destinations, event.shiftKey))
    return 'opened'
  }
  if (!isTerminalLinkActionActivation(event)) {
    return 'unhandled'
  }

  const host = deps.discoveryHost
  if (host && host.anchor.isConnected && host.event.isTrusted) {
    const source = { ...deps, route: deps, currentRoute: host.currentRoute }
    const actionContext = linkDiscoveryContext(url, source)
    if (actionContext) {
      event.preventDefault()
      showLinkDiscovery({
        url,
        source,
        actionContext,
        event: host.event,
        trigger: domLinkDiscoveryTrigger(host.anchor, host.scrollAnchor),
        extra: {},
        restoreFocus: deps.restoreFocus,
        present: deps.request,
        close: host.close,
        onOutside: host.onOutside,
        open: (destination, onAdmission, isSourceCurrent) =>
          openNativeChatWebLink(
            url,
            { ...deps, actionContext, onAdmission, isSourceCurrent },
            destination
          )
      })
      return 'chooser'
    }
  }

  if (!deps.actionsEnabled) {
    if (deps.plainClickBehavior === 'none') {
      return 'unhandled'
    }
    event.preventDefault()
    open(deps.destinations.primary)
    return 'opened'
  }
  event.preventDefault()
  const keyboardAnchor = event.detail === 0 ? event.currentTarget?.getBoundingClientRect() : null
  const actionContext = deps.rememberHost
    ? captureLinkActionContext(deps.worktreeId, deps.sourceTabId)
    : undefined
  const chooserDeps = actionContext ? { ...deps, actionContext } : deps
  const rememberEligible = Boolean(
    deps.rememberHost &&
    actionContext &&
    canRememberLinkChoice({
      plainClick: true,
      mode: deps.rememberHost.mode,
      destinations: deps.destinations,
      actionContext
    })
  )
  deps.request({
    anchorX: keyboardAnchor?.left ?? event.clientX,
    anchorY: keyboardAnchor?.bottom ?? event.clientY,
    destination: url,
    kind: 'url',
    restoreFocus: deps.restoreFocus,
    ...(deps.rememberHost && actionContext ? { linkPreferenceHost: true, rememberEligible } : {}),
    ...buildHttpLinkActions(
      deps.destinations,
      (destination, choice) => {
        // Only an eligible chooser saves, whatever the caller passes.
        const onAdmission =
          rememberEligible && destination ? rememberOnAdmission(destination, choice) : undefined
        openNativeChatWebLink(
          url,
          { ...chooserDeps, ...(onAdmission ? { onAdmission } : {}) },
          destination
        )
      },
      {
        ...deps,
        url,
        openInSourceGroup: () => openNativeChatWebLink(url, chooserDeps, 'orca', true)
      }
    )
  })
  return 'chooser'
}
