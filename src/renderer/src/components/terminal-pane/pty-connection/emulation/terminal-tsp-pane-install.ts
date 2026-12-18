import { useAppStore } from '@/store'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { isPaneReplaying } from '../../snapshots/replay-guard'
import { TerminalTspPaneHost } from '../../tsp/terminal-tsp-pane-host'
import { registerTspPaneHost } from '../../tsp/tsp-pane-host-registry'

// Install after bindDesktopCapabilityReplyGate so hello replies share DA1's immediate, owner-gated path.
export function installPaneTspHost(session: ConnectPanePtySession): void {
  const host = new TerminalTspPaneHost({
    terminal: session.pane.terminal,
    sendReply: (data) => session.sendDesktopQueryReplyImmediate(data),
    sendEvent: (data) =>
      session.canSendDesktopQueryReply() &&
      session.transport.sendInputImmediate(data, { suppressWhenHostOwnsQueries: false }),
    canReply: () => session.canSendDesktopQueryReply(),
    isReplaying: () => isPaneReplaying(session.deps.replayingPanesRef, session.pane.id),
    isVisible: () => session.deps.isVisibleRef.current === true,
    // Windows ConPTY passes only the OSC 877 form through to the program.
    replyEncoding: session.isNativeWindowsConpty ? 'osc877' : 'apc',
    isEnabled: () => useAppStore.getState().settings?.experimentalTspSurfaces === true
  })
  const unregister = registerTspPaneHost(session.pane.terminal, host, session.deps.tabId)
  session.tspPaneHost = host
  session.disposeTspPaneHost = (): void => {
    unregister()
    host.dispose()
  }
}
