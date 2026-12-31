import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { FitHoldMode } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import type { PtyTransport } from '../pty-transport/pty-transport-types'

type TerminalGrid = { cols: number; rows: number }

export function claimRemoteDesktopViewport(
  pane: ManagedPane,
  transport: PtyTransport | undefined,
  proposed: TerminalGrid | null,
  fallback: TerminalGrid = pane.terminal
): void {
  const { cols, rows } = proposed ?? fallback
  if (!(cols > 0 && rows > 0)) {
    return
  }
  const sent = transport?.claimViewport?.(cols, rows)
  if (sent && proposed) {
    pane.fitAddon.recordFit?.('geometry-report')
  }
}

export function shouldClaimRemoteDesktopViewport(args: {
  holdMode: FitHoldMode
  prior: TerminalGrid | null
  current: TerminalGrid
  paneGeometryChanged: boolean
  paneVisible: boolean
  documentVisible: boolean
  documentFocused: boolean
}): boolean {
  return Boolean(
    args.holdMode === 'remote-desktop-fit' &&
    (args.paneGeometryChanged ||
      (args.prior &&
        (args.prior.cols !== args.current.cols || args.prior.rows !== args.current.rows))) &&
    args.paneVisible &&
    args.documentVisible &&
    args.documentFocused
  )
}
