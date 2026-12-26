import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import type {
  PaneAgentRestartReply,
  PaneAgentRestartRequest,
  PaneAgentRestartResult
} from '../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'
import type { ChatAgentWatchdogPane, ChatAgentWatchdogRecord } from './chat-agent-watchdog-types'

const WINDOW_RESTART_TIMEOUT_MS = 15_000

/** The window's own Resume of the pane; null when there is no window (a serve host), it does not show the pane,
 *  or it does not answer. */
export async function requestChatAgentRestartInWindow(
  requireLiveWindowId: () => number,
  pane: ChatAgentWatchdogPane,
  record: ChatAgentWatchdogRecord
): Promise<PaneAgentRestartResult | null> {
  let windowId: number
  try {
    windowId = requireLiveWindowId()
  } catch {
    return null
  }
  const reply = await getRuntimeDesktopSurface()
    .requestRenderer<PaneAgentRestartReply>(windowId, {
      channel: 'terminal:requestPaneAgentRestart',
      replyChannel: 'terminal:paneAgentRestartReply',
      payload: {
        paneKey: pane.paneKey,
        mode: 'resume',
        agent: pane.agent,
        sessionId: record.state.sessionId,
        transcriptPath: record.state.transcriptPath ?? null,
        ...(record.launchConfig ? { launchConfig: record.launchConfig } : {}),
        // The terminal the watchdog found its agent gone in; a pane that moved on since is not resumed.
        expectedTerminal: { ptyId: pane.ptyId },
        onlyInChatView: true
      } satisfies PaneAgentRestartRequest,
      timeoutMs: WINDOW_RESTART_TIMEOUT_MS,
      timeoutMessage: 'Agent restart timed out'
    })
    .catch(() => null)
  return reply && (reply.result.ok || reply.result.reason !== 'pane_unavailable')
    ? reply.result
    : null
}
