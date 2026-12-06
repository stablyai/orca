import {
  buildHttpLinkActions,
  type HttpLinkActionDestinations,
  type HttpLinkDestination,
  type LinkActionContext
} from '@/lib/browser/navigation/http-link-destinations'
import type {
  HttpLinkAdmission,
  HttpLinkSourceOwner
} from '@/lib/browser/navigation/http-link-routing'
import { isLinkDiscoveryPending, canDiscoverLink } from '@/lib/links/preferences/link-discovery'
import { rememberOnAdmission } from '@/lib/links/preferences/link-remember-choice'
import { captureLinkActionContext } from '@/lib/links/preferences/link-action-context'
import { useAppStore } from '@/store'
import { parseRoutableExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { resolveWorktreeOperationRouteForHost } from '@/lib/workspace/ownership/worktree-operation-route'
import type { LinkActionRequest } from './link-action-request'
import {
  refocusActiveDiscovery,
  startLinkDiscoveryInteraction,
  type LinkDiscoveryTrigger
} from './link-discovery-interaction'

export type LinkDiscoveryRoute = {
  sourceOwner: HttpLinkSourceOwner
  destinations: HttpLinkActionDestinations
}

function sameSource(a: HttpLinkSourceOwner, b: HttpLinkSourceOwner): boolean {
  switch (a.kind) {
    case 'local':
      return b.kind === 'local'
    case 'ssh':
      return b.kind === 'ssh' && a.connectionId === b.connectionId
    case 'runtime':
      return b.kind === 'runtime' && a.runtimeEnvironmentId === b.runtimeEnvironmentId
    case 'unknown':
      return false
  }
}

export type LinkDiscoverySource = {
  worktreeId: string
  sourceTabId?: string | null
  route: LinkDiscoveryRoute
  currentRoute: () => LinkDiscoveryRoute | null
}

function matchesSourceHost(source: LinkDiscoverySource, context: LinkActionContext): boolean {
  const host = parseRoutableExecutionHostId(context.clickHostId)
  const owner = source.route.sourceOwner
  if (owner.kind === 'runtime' && host) {
    return host.kind === 'runtime'
      ? host.environmentId === owner.runtimeEnvironmentId
      : host.kind === 'ssh' &&
          resolveWorktreeOperationRouteForHost(useAppStore.getState(), source.worktreeId, host.id)
            ?.runtimeEnvironmentId === owner.runtimeEnvironmentId
  }
  return owner.kind === 'local'
    ? host?.kind === 'local'
    : owner.kind === 'ssh' && host?.kind === 'ssh' && owner.connectionId === host.targetId
}

export function linkDiscoveryContext(
  url: string,
  source: LinkDiscoverySource
): LinkActionContext | null {
  if (
    !isLinkDiscoveryPending(useAppStore.getState().settings) ||
    source.route.sourceOwner.kind === 'unknown'
  ) {
    return null
  }
  const context = captureLinkActionContext(source.worktreeId, source.sourceTabId)
  return matchesSourceHost(source, context) &&
    canDiscoverLink(url, source.route.destinations, context)
    ? context
    : null
}

export function showLinkDiscovery<Extra extends object>(args: {
  url: string
  source: LinkDiscoverySource
  actionContext: LinkActionContext
  event: MouseEvent
  trigger: LinkDiscoveryTrigger
  extra: Extra
  restoreFocus: () => void
  present: (request: LinkActionRequest & Extra) => void
  close: (request: LinkActionRequest & Extra) => void
  onOutside?: (event: PointerEvent) => void
  open: (
    destination: HttpLinkDestination,
    admit: (outcome: HttpLinkAdmission) => void,
    stillOwned: () => boolean
  ) => void
}): void {
  const { url, source, actionContext, event, trigger, restoreFocus, open } = args
  event.preventDefault()
  if (refocusActiveDiscovery(event)) {
    return
  }
  const stillOwned = (): boolean => {
    const current = source.currentRoute()
    return Boolean(
      current &&
      sameSource(source.route.sourceOwner, current.sourceOwner) &&
      canDiscoverLink(url, current.destinations, actionContext) &&
      matchesSourceHost(source, actionContext) &&
      captureLinkActionContext(source.worktreeId, source.sourceTabId).clickHostId ===
        actionContext.clickHostId
    )
  }
  const actions = buildHttpLinkActions({ primary: 'system', alternate: 'orca' }, (destination) => {
    if (
      !destination ||
      !request.discovery?.claimSelection() ||
      !isLinkDiscoveryPending(useAppStore.getState().settings) ||
      // Before Remember starts: starting it supersedes an earlier selection that is still saving.
      !stillOwned()
    ) {
      return
    }
    const admit = rememberOnAdmission(destination, { remember: true })
    open(destination, (outcome) => admit?.(stillOwned() ? outcome : 'superseded'), stillOwned)
  })
  const discoveryAnchor = trigger.anchorRect(event)
  const request: LinkActionRequest & Extra = {
    ...args.extra,
    kind: 'url',
    destination: url,
    anchorX: discoveryAnchor.left,
    anchorY: discoveryAnchor.top,
    discoveryAnchor,
    primary: actions.primary,
    alternate: actions.alternate,
    restoreFocus,
    discovery: startLinkDiscoveryInteraction(
      trigger,
      event,
      () => args.close(request),
      restoreFocus,
      args.onOutside,
      stillOwned
    )
  }
  args.present(request)
}

export function domLinkDiscoveryTrigger(
  element: HTMLElement,
  scrollAnchor?: HTMLElement | null
): LinkDiscoveryTrigger {
  const href = element.getAttribute('href')
  return {
    element,
    scrollAnchor,
    anchorRect: (event) => {
      const bounds = element.getBoundingClientRect()
      if (event.detail === 0) {
        return bounds
      }
      const clickedLine = Array.from(element.getClientRects()).find(
        (rect) =>
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
      )
      return clickedLine
        ? new DOMRect(clickedLine.left, bounds.top, clickedLine.width, bounds.height)
        : bounds
    },
    matches: (event) => event.composedPath().includes(element),
    isLive: () =>
      element.isConnected &&
      scrollAnchor?.isConnected !== false &&
      element.getAttribute('href') === href
  }
}
