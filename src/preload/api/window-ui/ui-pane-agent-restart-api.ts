import { ipcRenderer } from 'electron'
import type {
  PaneAgentRestartReply,
  PaneAgentRestartRequest
} from '../../../shared/native-chat/agent-presence/pane-agent-restart-contract'

/** Optional: a browser client has no panes a host relays restarts to. */
export type PaneAgentRestartUiApi = {
  /** A paired client asks this window to restart a pane's agent in place. */
  onRequestPaneAgentRestart?: (
    callback: (data: PaneAgentRestartRequest & { requestId: string }) => void
  ) => () => void
  replyPaneAgentRestart?: (reply: PaneAgentRestartReply) => void
}

export const paneAgentRestartUiApi = {
  onRequestPaneAgentRestart: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: PaneAgentRestartRequest & { requestId: string }
    ) => callback(data)
    ipcRenderer.on('terminal:requestPaneAgentRestart', listener)
    return () => ipcRenderer.removeListener('terminal:requestPaneAgentRestart', listener)
  },
  replyPaneAgentRestart: (reply) => ipcRenderer.send('terminal:paneAgentRestartReply', reply)
} satisfies PaneAgentRestartUiApi
