import { httpLinkModeFor, usesHttpLinkMode } from '@/lib/links/preferences/http-link-mode'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { HttpLinkActionDestinations } from '@/lib/browser/navigation/http-link-destinations'
import { isConfirmedLocalTerminalSource } from '../links/http/terminal-http-link-source-owner'
import { terminalLinkClickBehaviorFor } from '../links/gestures/terminal-link-click-behavior'
import type { TerminalLinkActionContext } from '../links/terminal-link-action-request'
import type { UseTerminalPaneLifecycleDeps } from './terminal-pane-lifecycle-types'
import type { TerminalPaneLifecycleRefs } from './use-terminal-pane-lifecycle-refs'

export function createTerminalPaneLinkActionContext(
  deps: UseTerminalPaneLifecycleDeps,
  refs: TerminalPaneLifecycleRefs,
  getHttpLinkSourceOwnerForPane: (paneId: number) => HttpLinkSourceOwner,
  getHttpLinkActionDestinations: (paneId: number, url: string) => HttpLinkActionDestinations
): (paneId: number, forHttp?: boolean) => TerminalLinkActionContext | null {
  return (paneId: number, forHttp = false): TerminalLinkActionContext | null => {
    const plainClickBehavior = terminalLinkClickBehaviorFor(deps.settingsRef.current)
    const middleClickBehavior = deps.settingsRef.current?.terminalUrlMiddleClickBehavior ?? 'open'
    if (!forHttp && plainClickBehavior === 'none' && middleClickBehavior === 'none') {
      return null
    }
    // Desktop URLs follow the link mode unless plain clicks are left to the terminal app.
    const rememberMode = usesHttpLinkMode() ? httpLinkModeFor(deps.settingsRef.current) : undefined
    const httpPlainClickBehavior =
      rememberMode && plainClickBehavior !== 'none'
        ? rememberMode === 'ask'
          ? 'actions'
          : 'open'
        : plainClickBehavior
    const pane = deps.managerRef.current?.getPanes().find((candidate) => candidate.id === paneId)
    const pointerGesture = refs.linkPointerGesturesRef.current.get(paneId)
    const binding = refs.httpLinkClickFallbackDisposablesRef.current.get(paneId)
    if (!pane || !pointerGesture || !binding) {
      return null
    }
    const transport = forHttp ? deps.paneTransportsRef.current.get(paneId) : undefined
    const ptyId = transport?.getPtyId()
    const sourceOwner = getHttpLinkSourceOwnerForPane(paneId)
    return {
      paneId,
      pointerGesture,
      claimPtyMouse: binding.ptyMouseSuppression.claimAction,
      claimDirectPtyMouse: binding.ptyMouseSuppression.claimDirectAction,
      request: deps.requestTerminalLinkAction,
      focusTerminal: () => pane.terminal.focus(),
      plainClickBehavior,
      httpPlainClickBehavior,
      ...(rememberMode ? { rememberMode } : {}),
      middleClickBehavior,
      sourceOwner,
      ...(forHttp &&
      ptyId &&
      deps.closeTerminalLinkActions &&
      (sourceOwner.kind !== 'local' || isConfirmedLocalTerminalSource(transport))
        ? {
            discovery: {
              take: binding.takeDiscoveryGesture,
              close: deps.closeTerminalLinkActions,
              currentRoute: (url: string) =>
                deps.paneTransportsRef.current.get(paneId)?.getPtyId() === ptyId
                  ? {
                      sourceOwner: getHttpLinkSourceOwnerForPane(paneId),
                      destinations: getHttpLinkActionDestinations(paneId, url)
                    }
                  : null
            }
          }
        : {})
    }
  }
}
