import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import type {
  PaneAgentRestartReply,
  PaneAgentRestartResult
} from '../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'
import type { ChatAgentWatchdogPane, ChatAgentWatchdogRecord } from './chat-agent-watchdog-types'

const WINDOW_RESTART_TIMEOUT_MS = 15_000

/** Asks the window showing the pane to resume its agent, as its Resume button does; null when the window can't, so
 *  the host restarts the pane itself. The checked terminal goes along, so a pane running a newer one refuses. */
export async function requestWindowChatAgentRestart(
  authoritativeWindowId: () => number,
  pane: ChatAgentWatchdogPane,
  record: ChatAgentWatchdogRecord
): Promise<PaneAgentRestartResult | null> {
  let windowId: number
  try {
    windowId = authoritativeWindowId()
  } catch {
    // A serve host has no window: the host restarts the pane itself.
    return null
  }
  const reply = await getRuntimeDesktopSurface()
    .requestRenderer<PaneAgentRestartReply>(windowId, {
      channel: 'terminal:requestPaneAgentRestart',
      replyChannel: 'terminal:paneAgentRestartReply',
      payload: {
        paneKey: pane.paneKey,
        ptyId: pane.ptyId,
        mode: 'resume',
        agent: pane.agent,
        sessionId: record.state.sessionId,
        transcriptPath: record.state.transcriptPath ?? null,
        ...(record.launchConfig ? { launchConfig: record.launchConfig } : {})
      },
      timeoutMs: WINDOW_RESTART_TIMEOUT_MS,
      timeoutMessage: 'Agent restart timed out'
    })
    .catch(() => null)
  return reply && (reply.result.ok || reply.result.reason !== 'pane_unavailable')
    ? reply.result
    : null
}
