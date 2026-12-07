import { maskUserText } from '../diagnostics/shell-log-path-masking'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import type { BridgeClearableRouteParam } from '../bridge/page-lifecycle/bridge-route-update'
import { SESSION_PANE_INTENT_PARAM } from '../../session/session-pane-intent'

/** Unsupported item navigation leaves the document alive and consumes only that request. */
export function reportPageRouteRefusal(
  issue: string,
  args: {
    route: BridgeInitRoute
    clear: (param: BridgeClearableRouteParam, value: string, intent?: string) => void
    updateNeeded: () => void
    documentFailed: (detail?: string) => void
  }
): void {
  if (issue !== 'bot-item-links-unsupported') {
    const trimmed = issue.trim()
    args.documentFailed(trimmed === '' ? undefined : maskUserText(trimmed))
    return
  }
  const paneIntent = args.route.params?.[SESSION_PANE_INTENT_PARAM]
  for (const param of ['paneKey', 'botItem'] as const) {
    const value = args.route.params?.[param]
    if (value !== undefined) {
      args.clear(param, value, param === 'paneKey' ? paneIntent : undefined)
    }
  }
  args.updateNeeded()
}
