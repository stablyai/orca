import { maskUserText } from '../diagnostics/shell-log-path-masking'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import type { BridgeClearableRouteParam } from '../bridge/page-lifecycle/bridge-route-update'

/** Unsupported item navigation leaves the document alive and consumes only that request; a build that cannot scope a remote route rechecks or walls to update the computer. */
export function reportPageRouteRefusal(
  issue: string,
  args: {
    route: BridgeInitRoute
    clear: (param: BridgeClearableRouteParam, value: string) => void
    updateNeeded: () => void
    routeUnsupported: () => void
    documentFailed: (detail?: string) => void
  }
): void {
  if (issue === 'ambiguous-workspace-peer-route') {
    return
  }
  if (issue === 'workspace-peer-open-unsupported') {
    args.updateNeeded()
    return
  }
  if (
    issue === 'relayed-group-rooms-unsupported' ||
    issue === 'workspace-peer-routes-unsupported'
  ) {
    args.routeUnsupported()
    return
  }
  if (issue !== 'bot-item-links-unsupported') {
    const trimmed = issue.trim()
    args.documentFailed(trimmed === '' ? undefined : maskUserText(trimmed))
    return
  }
  for (const param of ['paneKey', 'botItem'] as const) {
    const value = args.route.params?.[param]
    if (value !== undefined) {
      args.clear(param, value)
    }
  }
  args.updateNeeded()
}
