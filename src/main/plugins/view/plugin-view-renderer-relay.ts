import { randomUUID } from 'node:crypto'
import { ipcMain, type IpcMainEvent, type WebContents } from 'electron'
import { addFanoutListener, addFanoutListeners } from '../../runtime/events/event-listener-fanout'
import {
  PLUGIN_CHAT_OPEN_AUTHORIZE_CHANNEL,
  PLUGIN_VIEW_REPLY_CHANNEL,
  PLUGIN_VIEW_REQUEST_CHANNEL,
  type PluginViewReply,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginHostCallScope } from '../workers/host-api/plugin-host-call-scope'
import { pluginViewReplySchema } from './plugin-view-reply-schema'
import {
  pluginChatOpenIsAuthorized,
  registerPluginChatOpen,
  unregisterPluginChatOpen
} from './plugin-chat-open-admission'

const chatOpenAuthorizations = new Map<string, WebContents>()
let authorizationBound = false

export function bindPluginChatOpenAuthorization(): void {
  if (authorizationBound) {
    return
  }
  authorizationBound = true
  ipcMain.handle(PLUGIN_CHAT_OPEN_AUTHORIZE_CHANNEL, (event, requestId: unknown): boolean => {
    const request =
      typeof requestId === 'string' ? chatOpenAuthorizations.get(requestId) : undefined
    if (!request || request !== event.sender || event.senderFrame !== event.sender.mainFrame) {
      return false
    }
    return typeof requestId === 'string' && pluginChatOpenIsAuthorized(requestId)
  })
}

export const PLUGIN_VIEW_RENDERER_UNAVAILABLE = 'renderer_unavailable'

/** Sends one view request to the window's renderer and waits for its matching reply. */
export function requestPluginViewFromRenderer(
  webContents: WebContents,
  body: PluginViewRequestBody,
  timeoutMs: number,
  scope?: PluginHostCallScope
): Promise<PluginViewReply> {
  if (webContents.isDestroyed()) {
    return Promise.reject(new Error(PLUGIN_VIEW_RENDERER_UNAVAILABLE))
  }
  scope?.signal?.throwIfAborted()
  const requestId = randomUUID()
  if (scope && body.kind === 'open-chat-session') {
    chatOpenAuthorizations.set(requestId, webContents)
    registerPluginChatOpen(requestId, body, scope)
  }
  return new Promise<PluginViewReply>((resolve, reject) => {
    const releases: (() => void)[] = []
    let settled = false
    const finish = (outcome: { reply: PluginViewReply } | { error: Error }): void => {
      if (settled) {
        return
      }
      settled = true
      unregisterPluginChatOpen(requestId)
      if (
        chatOpenAuthorizations.delete(requestId) &&
        'error' in outcome &&
        !webContents.isDestroyed()
      ) {
        try {
          webContents.send(PLUGIN_VIEW_REQUEST_CHANNEL, { kind: 'cancel-chat-open', requestId })
        } catch {
          // The renderer exited before receiving cancellation.
        }
      }
      clearTimeout(timer)
      for (const release of releases) {
        release()
      }
      if ('reply' in outcome) {
        resolve(outcome.reply)
      } else {
        reject(outcome.error)
      }
    }
    const timer = setTimeout(
      () =>
        finish({ error: new Error('Orca did not answer in time; is its window still loading?') }),
      timeoutMs
    )
    timer.unref?.()
    const onReply = (event: IpcMainEvent, raw: unknown): void => {
      if (event.sender !== webContents || (scope && event.senderFrame !== webContents.mainFrame)) {
        return
      }
      const parsed = pluginViewReplySchema.safeParse(raw)
      if (parsed.success && parsed.data.requestId === requestId) {
        finish({ reply: parsed.data })
      }
    }
    const onGone = (): void => finish({ error: new Error(PLUGIN_VIEW_RENDERER_UNAVAILABLE) })
    releases.push(
      addFanoutListener(ipcMain, PLUGIN_VIEW_REPLY_CHANNEL, onReply),
      addFanoutListeners(webContents, ['destroyed', 'render-process-gone'], onGone)
    )
    if (scope?.signal) {
      scope.signal.addEventListener('abort', onGone, { once: true })
      releases.push(() => scope.signal?.removeEventListener('abort', onGone))
    }
    try {
      webContents.send(PLUGIN_VIEW_REQUEST_CHANNEL, { ...body, requestId })
    } catch {
      onGone()
    }
  })
}
