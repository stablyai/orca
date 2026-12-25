import type { TerminalLinkClickBehavior } from '../../links/gestures/terminal-link-click-behavior'

export type TerminalMiddleClickOwner = 'autoscroll' | 'link' | 'paste' | 'tui' | 'none'

/** Autoscroll only claims the press when no existing terminal owner would consume it. */
export function resolveTerminalMiddleClickOwner(args: {
  primaryPasteEnabled: boolean
  mouseTrackingMode: string
  forceSelection: boolean
  modified: boolean
  hasSelection: boolean
  linkAtPoint: boolean
  middleClickBehavior: TerminalLinkClickBehavior
}): TerminalMiddleClickOwner {
  if (
    !args.modified &&
    args.middleClickBehavior !== 'none' &&
    !args.hasSelection &&
    args.linkAtPoint
  ) {
    return 'link'
  }
  if (!args.modified && !args.primaryPasteEnabled && args.mouseTrackingMode === 'none') {
    return 'autoscroll'
  }
  if (args.mouseTrackingMode !== 'none' && !args.forceSelection) {
    return 'tui'
  }
  if (args.primaryPasteEnabled) {
    return 'paste'
  }
  return 'none'
}
