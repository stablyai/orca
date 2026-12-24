import { AGENT_HOOK_NOTICE_CHANNEL } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import { randomUUID } from 'node:crypto'

import { ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'
import type {
  AgentLaunchTabPublished,
  AgentLaunchTabPublishReply,
  AgentLaunchTabPublishRequest
} from '../../../shared/agent-launch/contracts/agent-launch-tab-publication'
import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'

const AGENT_LAUNCH_TAB_PUBLISH_TIMEOUT_MS = 10_000

/** Asks the window to show a launch's tab under the host's ids; resolves with where it landed. */
export function requestAgentLaunchTabPublishFromRenderer(
  mainWindow: BrowserWindow,
  request: Omit<AgentLaunchTabPublishRequest, 'requestId'>
): Promise<AgentLaunchTabPublished> {
  if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
    return Promise.reject(new Error('renderer_unavailable'))
  }
  const webContents = mainWindow.webContents
  const requestId = randomUUID()
  return new Promise<AgentLaunchTabPublished>((resolve, reject) => {
    const finish = (error: Error | null, published?: AgentLaunchTabPublished): void => {
      clearTimeout(timeout)
      ipcMain.removeListener('agentLaunch:tabPublishReply', onReply)
      if (error) {
        reject(error)
      } else if (published) {
        resolve(published)
      }
    }
    const timeout = setTimeout(
      () => finish(new Error('agent_launch_tab_publish_timeout')),
      AGENT_LAUNCH_TAB_PUBLISH_TIMEOUT_MS
    )
    const onReply = (event: Electron.IpcMainEvent, reply: AgentLaunchTabPublishReply): void => {
      // Renderer-visible request IDs grant no authority; accept only the targeted window's reply.
      if (event.sender !== webContents || reply.requestId !== requestId) {
        return
      }
      if ('error' in reply) {
        finish(new Error(reply.error))
        return
      }
      finish(null, { tabId: reply.tabId, created: reply.created, placement: reply.placement })
    }
    ipcMain.on('agentLaunch:tabPublishReply', onReply)
    webContents.send('ui:publishAgentLaunchTab', { ...request, requestId })
  })
}

/**
 * The window's side of main's agent launches: tab publication, pane verdicts, drafts and recipes. Each
 * names its tab, so it goes to the window drawing that tab (R4), which may be a tab window. A launch's
 * CLI hooks notice, and an account move held for unsent text, name their terminal and go to the
 * window showing it.
 */
export function agentLaunchWindowNotices(routing: {
  resolveWindowForWorktreeTab: (worktreeId: string, tabId: string) => BrowserWindow | null
  sendTabEvent: (channel: string, payload: { worktreeId: string; tabId: string }) => unknown
  sendToTabOwner: (tabId: string, channel: string, payload: unknown) => unknown
  sendToPtyOwner: (ptyId: string, channel: string, payload: unknown) => unknown
}): Pick<
  RuntimeNotifier,
  | 'agentHeldForUnsentText'
  | 'agentHookNotice'
  | 'publishAgentLaunchTab'
  | 'agentLaunchPaneVerdict'
  | 'startupDraftNotPasted'
  | 'rememberLaunchRecipe'
> {
  return {
    publishAgentLaunchTab: (request) => {
      const targetWindow = routing.resolveWindowForWorktreeTab(request.worktreeId, request.tabId)
      if (!targetWindow) {
        return Promise.reject(new Error('renderer_unavailable'))
      }
      return requestAgentLaunchTabPublishFromRenderer(targetWindow, request)
    },
    agentLaunchPaneVerdict: (event) => routing.sendTabEvent('ui:agentLaunchPaneVerdict', event),
    startupDraftNotPasted: (event) => routing.sendTabEvent('ui:startupDraftNotPasted', event),
    rememberLaunchRecipe: (recipe) =>
      routing.sendToTabOwner(recipe.tabId, 'ui:launchRecipe', recipe),
    agentHeldForUnsentText: (ptyId, event) =>
      routing.sendToPtyOwner(ptyId, 'ui:agentHeldForUnsentText', event),
    agentHookNotice: (ptyId, notice) =>
      routing.sendToPtyOwner(ptyId, AGENT_HOOK_NOTICE_CHANNEL, notice)
  }
}
