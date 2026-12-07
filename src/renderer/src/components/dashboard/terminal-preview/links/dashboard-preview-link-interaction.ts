import type { PreviewTerminalLinkHandler } from '../../../standalone-terminal/rendering/preview-terminal-links'
import type { IBufferRange, Terminal } from '@xterm/xterm'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import { installTerminalLinkifierClickPriming } from '@/components/terminal-pane/links/gestures/terminal-linkifier-click-priming'
import { installTerminalLinkPointerGesture } from '@/components/terminal-pane/links/gestures/terminal-link-pointer-gesture'
import { installTerminalLinkPtyMouseSuppression } from '@/components/terminal-pane/links/gestures/terminal-link-pty-mouse-suppression'
import {
  requestTerminalLinkAction,
  type TerminalLinkActionContext
} from '@/components/terminal-pane/links/terminal-link-action-request'
import { isLinkDiscoveryPending } from '@/lib/links/preferences/link-discovery'
import {
  isTerminalDiscoveryGesture,
  terminalLinkDiscoveryGesture
} from '@/components/terminal-pane/links/http/terminal-link-discovery-gesture'
import {
  requestTerminalLinkDiscovery,
  terminalLinkDiscoveryContext
} from '@/components/terminal-pane/links/http/terminal-link-discovery'
import { terminalLinkClickBehaviorFor } from '@/components/terminal-pane/links/gestures/terminal-link-click-behavior'
import { httpLinkModeForLink, usesHttpLinkMode } from '@/lib/links/preferences/http-link-mode'
import {
  isTerminalLinkActionActivation,
  isTerminalLinkDirectActivation
} from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import { getTerminalBufferPositionForMouseEvent } from '@/components/terminal-pane/input/pointer/terminal-mouse-buffer-position'
import { findHttpLinkAtTerminalMouseEvent } from '@/components/terminal-pane/links/http/terminal-url-link-hit-testing'
import {
  findTerminalHttpLinkAtBufferPosition,
  rangeContainsBufferPosition
} from '../../../../../../shared/terminal/links/terminal-link-buffer-hit-testing'
import { httpLinkDirectClickDestination } from '@/lib/browser/navigation/http-link-destinations'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  dashboardPreviewHttpActions,
  dashboardPreviewDiscoveryRoute,
  type DashboardPreviewLinkSource
} from './dashboard-preview-http-actions'

export function installDashboardPreviewLinkInteraction(
  terminal: Terminal,
  deps: {
    defaultHandlers?: PreviewTerminalLinkHandler
    getSettings: () => GlobalSettings | null
    getSource: () => DashboardPreviewLinkSource | undefined
    onForegroundOpen: () => (() => void) | undefined
    request: (request: LinkActionRequest | null) => void
    close: (request: LinkActionRequest) => void
    sendInput: (data: string) => boolean | Promise<boolean>
  }
) {
  const element = terminal.element
  let disposed = false
  // Only the link whose own foreground open closed this preview keeps its source; close and replace don't.
  let foregroundHandoffUrl: string | null = null
  let hovered: { uri: string; range: IBufferRange } | null = null
  const isActionUri = (uri: string): boolean => /^https?:\/\//i.test(uri)
  const actionsFor = (uri: string, source = deps.getSource()) =>
    !disposed && source
      ? dashboardPreviewHttpActions(
          source,
          uri,
          deps.onForegroundOpen()
            ? () => {
                if (!disposed) {
                  foregroundHandoffUrl = uri
                  deps.onForegroundOpen()?.()
                }
              }
            : undefined
        )
      : null
  const target = (event: MouseEvent): string | null => {
    const position = getTerminalBufferPositionForMouseEvent(terminal, event)
    if (!position) {
      return null
    }
    if (hovered && rangeContainsBufferPosition(hovered.range, position, terminal.cols)) {
      return hovered.uri
    }
    return findTerminalHttpLinkAtBufferPosition(terminal.buffer.active, position, terminal.cols)
  }
  const primer = installTerminalLinkifierClickPriming(terminal)
  const gesture = installTerminalLinkPointerGesture(terminal)
  const discovery = terminalLinkDiscoveryGesture(terminal)
  const enabledTarget = (event: MouseEvent): boolean => {
    if (event.button !== 0) {
      return false
    }
    const uri = target(event)
    return Boolean(uri && actionsFor(uri))
  }
  const suppression = installTerminalLinkPtyMouseSuppression(
    terminal,
    enabledTarget,
    (event) =>
      gesture.canRequestAction(event) &&
      (armDiscovery(event) ||
        (terminalLinkClickBehaviorFor(deps.getSettings()) !== 'none' && enabledTarget(event))),
    (event) => gesture.canRequestAction(event),
    (event) => gesture.canRequestAction(event) && armDiscovery(event)
  )
  const linkContext = (
    source: DashboardPreviewLinkSource,
    uri: string
  ): TerminalLinkActionContext | null => {
    const actions = actionsFor(uri, source)
    const settings = deps.getSettings()
    const plainClickBehavior = terminalLinkClickBehaviorFor(settings)
    const httpPlainClickBehavior =
      actions && usesHttpLinkMode() && plainClickBehavior !== 'none'
        ? httpLinkModeForLink(settings, actions.destinations) === 'ask'
          ? 'actions'
          : 'open'
        : plainClickBehavior
    return actions
      ? {
          paneId: 0,
          pointerGesture: gesture,
          claimPtyMouse: suppression.claimAction,
          claimDirectPtyMouse: suppression.claimDirectAction,
          request: deps.request,
          focusTerminal: () => terminal.focus(),
          plainClickBehavior,
          httpPlainClickBehavior,
          middleClickBehavior: 'none',
          sourceOwner: actions.owner,
          discovery: {
            take: discovery.take,
            close: deps.close,
            currentRoute: (url) =>
              dashboardPreviewDiscoveryRoute(
                source,
                disposed ? (foregroundHandoffUrl === url ? source : undefined) : deps.getSource(),
                url,
                deps.onForegroundOpen()
              )
          }
        }
      : null
  }
  const armDiscovery = (event: MouseEvent): boolean => {
    const settings = deps.getSettings()
    const source = deps.getSource()
    return discovery.arm(
      event,
      isLinkDiscoveryPending(settings) &&
        isTerminalDiscoveryGesture(event, terminalLinkClickBehaviorFor(settings)),
      (uri) =>
        Boolean(
          source &&
          terminalLinkDiscoveryContext(
            event,
            uri,
            linkContext(source, uri),
            source.worktreeId,
            source.tabId
          )
        )
    )
  }
  const activate = (
    event: MouseEvent,
    uri: string,
    range?: Parameters<PreviewTerminalLinkHandler['activate']>[2]
  ): void => {
    if (!isActionUri(uri)) {
      if (!disposed && range) {
        deps.defaultHandlers?.activate(event, uri, range)
      }
      return
    }
    const source = deps.getSource()
    const actions = source && actionsFor(uri, source)
    if (event.defaultPrevented || event.button !== 0 || !source || !actions) {
      return
    }
    const context = linkContext(source, uri)
    const discovered = requestTerminalLinkDiscovery(
      event,
      uri,
      context,
      source.worktreeId,
      source.tabId,
      (destination, admit, stillOwned, { actionContext, url: target }) => {
        const current = actionsFor(target, source)
        if (current) {
          current.openDiscovery(destination, admit, stillOwned, actionContext)
        } else {
          admit('superseded')
        }
      }
    )
    if (discovered !== undefined) {
      if (discovered) {
        terminal.clearSelection()
      }
      return
    }
    if (isTerminalLinkDirectActivation(event)) {
      // Shift after a discovery press opens here unless that press already went to the PTY.
      if (!suppression.claimDirectAction()) {
        return
      }
      event.preventDefault()
      actions.open(httpLinkDirectClickDestination(actions.destinations, event.shiftKey))
      terminal.clearSelection()
    } else if (
      requestTerminalLinkAction(event, context, {
        destination: uri,
        copyValue: uri,
        kind: 'url',
        primary: actions.primary,
        alternate: actions.alternate,
        secondaryActions: actions.secondaryActions,
        ...(usesHttpLinkMode()
          ? { linkPreferenceHost: true, rememberEligible: actions.rememberEligible }
          : {})
      })
    ) {
      terminal.clearSelection()
    }
  }
  const handlers: PreviewTerminalLinkHandler = {
    activate,
    hover: (event, uri, range) => {
      hovered = isActionUri(uri) ? { uri, range } : null
      deps.defaultHandlers?.hover?.(event, uri, range)
    },
    leave: (event, uri, range) => {
      hovered = null
      deps.defaultHandlers?.leave?.(event, uri, range)
    }
  }
  const fallback = (event: MouseEvent): void => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      !(isTerminalLinkDirectActivation(event) || isTerminalLinkActionActivation(event))
    ) {
      return
    }
    const uri = findHttpLinkAtTerminalMouseEvent(terminal, event)
    if (uri) {
      activate(event, uri)
    }
  }
  const context = (event: MouseEvent): void => {
    if (
      event.defaultPrevented ||
      event.button !== 2 ||
      event.ctrlKey ||
      event.metaKey ||
      terminal.hasSelection() ||
      (deps.getSettings()?.terminalRightClickToPaste ?? isWindowsUserAgent())
    ) {
      return
    }
    const uri = target(event)
    const actions = uri && actionsFor(uri)
    if (!uri || !actions) {
      return
    }
    event.preventDefault()
    deps.request({
      destination: uri,
      copyValue: uri,
      kind: 'url',
      anchorX: event.clientX,
      anchorY: event.clientY,
      primary: actions.primary,
      alternate: actions.alternate,
      secondaryActions: actions.secondaryActions,
      restoreFocus: () => terminal.focus()
    })
  }
  element?.addEventListener('mouseup', fallback)
  element?.addEventListener('contextmenu', context)
  let forwarded: boolean | Promise<boolean> | undefined
  const forward = (data: string): void => {
    forwarded = deps.sendInput(data)
  }
  return {
    handlers,
    sendInput: (data: string): boolean | Promise<boolean> => {
      forwarded = undefined
      suppression.handlePtyInput(data, forward)
      return forwarded ?? false
    },
    dispose: () => {
      disposed = true
      deps.request(null)
      hovered = null
      suppression.dispose()
      gesture.dispose()
      primer.dispose()
      element?.removeEventListener('mouseup', fallback)
      element?.removeEventListener('contextmenu', context)
      element?.removeAttribute('title')
    }
  }
}
