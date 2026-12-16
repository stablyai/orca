import type { BrowserWindow } from 'electron'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'
import { fullAppWindows } from '../app-window-registry'
import { requestAgentPaneActivityFromRenderer } from '../renderer-relays/agent-pane-activity-relay'
import { requestChatDraftProbeFromWindows } from '../renderer-relays/chat-draft-probe-relay'

/** Agent-pane and chat-draft questions only a window can answer. */
export function chatWindowRequests(routing: {
  resolveLiveWindow: (windowKey: string) => BrowserWindow | null
}): Pick<RuntimeNotifier, 'applyAgentPaneActivity' | 'probeChatDraft'> {
  return {
    applyAgentPaneActivity: (change) => {
      const mainWin = routing.resolveLiveWindow(MAIN_WINDOW_KEY)
      return mainWin
        ? requestAgentPaneActivityFromRenderer(mainWin, change)
        : Promise.reject(new Error('renderer_unavailable'))
    },
    probeChatDraft: (sessionId, tabIds) =>
      requestChatDraftProbeFromWindows(
        fullAppWindows().map(({ window }) => window),
        sessionId,
        tabIds
      )
  }
}
