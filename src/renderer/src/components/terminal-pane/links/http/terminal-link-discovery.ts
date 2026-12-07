import {
  linkDiscoveryContext,
  showLinkDiscovery,
  type LinkDiscoverySource
} from '@/components/link-actions/link-discovery-request'
import type { HttpLinkAdmission } from '@/lib/browser/navigation/http-link-routing'
import type { HttpLinkDestination } from '@/lib/browser/navigation/http-link-destinations'
import type { TerminalLinkActionContext } from '../terminal-link-action-request'
import { isLinkDiscoveryPending } from '@/lib/links/preferences/link-discovery'
import { useAppStore } from '@/store'
import {
  canonicalTerminalHttpLink,
  isTerminalDiscoveryGesture
} from './terminal-link-discovery-gesture'

export function terminalLinkDiscoveryContext(
  event: MouseEvent,
  url: string,
  context: TerminalLinkActionContext | null | undefined,
  worktreeId: string,
  sourceTabId?: string | null
) {
  const getRoute = context?.discovery?.currentRoute
  if (
    !getRoute ||
    !isLinkDiscoveryPending(useAppStore.getState().settings) ||
    !isTerminalDiscoveryGesture(
      event,
      context?.httpPlainClickBehavior ?? context?.plainClickBehavior
    )
  ) {
    return null
  }
  const canonicalUrl = canonicalTerminalHttpLink(url)
  if (!canonicalUrl) {
    return null
  }
  const route = getRoute(canonicalUrl)
  if (!route) {
    return null
  }
  const source: LinkDiscoverySource = {
    worktreeId,
    sourceTabId,
    route,
    currentRoute: () => getRoute(canonicalUrl)
  }
  const actionContext = linkDiscoveryContext(canonicalUrl, source)
  return actionContext ? { source, actionContext, url: canonicalUrl } : null
}

export function requestTerminalLinkDiscovery(
  event: MouseEvent,
  url: string,
  context: TerminalLinkActionContext | null | undefined,
  worktreeId: string,
  sourceTabId: string | null | undefined,
  open: (
    destination: HttpLinkDestination,
    admission: (outcome: HttpLinkAdmission) => void,
    stillOwned: () => boolean,
    capture: NonNullable<ReturnType<typeof terminalLinkDiscoveryContext>>
  ) => void
): boolean | undefined {
  const capture = terminalLinkDiscoveryContext(event, url, context, worktreeId, sourceTabId)
  if (!capture || !context?.discovery) {
    return undefined
  }
  const trigger =
    context.pointerGesture.canRequestAction(event) && context.discovery.take(event, url)
  if (!trigger || !context.claimPtyMouse()) {
    return false
  }
  showLinkDiscovery({
    ...capture,
    event,
    trigger,
    extra: { paneId: context.paneId },
    restoreFocus: context.focusTerminal,
    present: context.request,
    close: context.discovery.close,
    open: (destination, admission, stillOwned) => open(destination, admission, stillOwned, capture)
  })
  return true
}
