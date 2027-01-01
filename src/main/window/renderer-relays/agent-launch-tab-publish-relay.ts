import { AGENT_HOOK_NOTICE_CHANNEL } from '#shared/agent-hook-listener/configuration/agent-hook-notice'
import type { RuntimeNotifierWindowChannel as WinCh } from '#shared/backend/backend-window-relay-channels'
import { randomUUID } from 'node:crypto'

import type {
  AgentLaunchTabPublished,
  AgentLaunchTabPublishReply,
  AgentLaunchTabPublishRequest
} from '#shared/agent-launch/contracts/agent-launch-tab-publication'
import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'
import { addFanoutListener } from '../../runtime/events/event-listener-fanout'
import type {
  RendererRelayWindow,
  RendererReplyEvent,
  RendererReplySource
} from './renderer-reply-source'

const AGENT_LAUNCH_TAB_PUBLISH_TIMEOUT_MS = 10_000

/** Asks the window to show a launch's tab under the host's ids; resolves with where it landed. */
function requestAgentLaunchTabPublishFromRenderer(
  mainWindow: RendererRelayWindow,
  request: Omit<AgentLaunchTabPublishRequest, 'requestId'>,
  replySource: RendererReplySource
): Promise<AgentLaunchTabPublished> {
  if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
    return Promise.reject(new Error('renderer_unavailable'))
  }
  const webContents = mainWindow.webContents
  const targetWebContentsId = webContents.id
  const requestId = randomUUID()
  return new Promise<AgentLaunchTabPublished>((resolve, reject) => {
    const finish = (error: Error | null, published?: AgentLaunchTabPublished): void => {
      clearTimeout(timeout)
      releaseReply()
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
    const onReply = (event: RendererReplyEvent, reply: AgentLaunchTabPublishReply): void => {
      // Renderer-visible request IDs grant no authority; accept only the targeted window's reply.
      if (event.sender.id !== targetWebContentsId || reply.requestId !== requestId) {
        return
      }
      if ('error' in reply) {
        finish(new Error(reply.error))
        return
      }
      finish(null, { tabId: reply.tabId, created: reply.created, placement: reply.placement })
    }
    const releaseReply = addFanoutListener(replySource, 'agentLaunch:tabPublishReply', onReply)
    webContents.send('ui:publishAgentLaunchTab', { ...request, requestId })
  })
}

/**
 * The window's side of main's agent launches: tab publication, pane verdicts, drafts and recipes. Each
 * names its tab, so it goes to the window drawing that tab, which may be a tab window. A launch's
 * CLI hooks notice, and an account move held for unsent text, name their terminal and go to the
 * window showing it.
 */
export function agentLaunchWindowNotices(routing: {
  resolveWindowForWorktreeTab: (worktreeId: string, tabId: string) => RendererRelayWindow | null
  sendTabEvent: (channel: WinCh, payload: { worktreeId: string; tabId: string }) => unknown
  sendToTabOwner: (tabId: string, channel: WinCh, payload: unknown) => unknown
  sendToPtyOwner: (ptyId: string, channel: WinCh, payload: unknown) => unknown
  readonly replySource: RendererReplySource
}): Pick<
  RuntimeNotifier,
  | 'agentHeldForUnsentText'
  | 'terminalMoveFailed'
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
      return requestAgentLaunchTabPublishFromRenderer(targetWindow, request, routing.replySource)
    },
    agentLaunchPaneVerdict: (event) => routing.sendTabEvent('ui:agentLaunchPaneVerdict', event),
    startupDraftNotPasted: (event) => routing.sendTabEvent('ui:startupDraftNotPasted', event),
    rememberLaunchRecipe: (recipe) =>
      routing.sendToTabOwner(recipe.tabId, 'ui:launchRecipe', recipe),
    agentHeldForUnsentText: (ptyId, event) =>
      routing.sendToPtyOwner(ptyId, 'ui:agentHeldForUnsentText', event),
    terminalMoveFailed: (event) => routing.sendTabEvent('ui:terminalMoveFailed', event),
    agentHookNotice: (ptyId, notice) =>
      routing.sendToPtyOwner(ptyId, AGENT_HOOK_NOTICE_CHANNEL, notice)
  }
}
