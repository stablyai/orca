import { randomUUID } from 'node:crypto'
import { ipcMain, type IpcMainEvent, type WebContents } from 'electron'
import { addFanoutListener, addFanoutListeners } from '../../runtime/events/event-listener-fanout'
import {
  PLUGIN_VIEW_REPLY_CHANNEL,
  PLUGIN_VIEW_REQUEST_CHANNEL,
  type PluginViewConfirmResult,
  type PluginViewReply,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import { pluginHostCallRevoked } from '../workers/host-api/plugin-host-call-scope'
import { pluginViewReplySchema } from './plugin-view-reply-schema'

export const PLUGIN_VIEW_RENDERER_UNAVAILABLE = 'renderer_unavailable'

/** Who a view request acts for: rechecked when the renderer confirms, and aborted with its caller. */
export type PluginViewRequestOptions = {
  assertActive?: () => void
  signal?: AbortSignal
}

type InFlightPluginViewRequest = {
  settled: boolean
  assertActive?: () => void
  /** Ends the pending request as revoked, without waiting for the renderer. */
  revoke: (error: Error) => void
}

const inFlight = new Map<string, InFlightPluginViewRequest>()

function abortError(): Error {
  const error = new Error('The plugin call that asked for this view was cancelled')
  error.name = 'AbortError'
  return error
}

/**
 * Whether `requestId` may still change the view: main is still waiting for its reply and the plugin
 * that asked kept its approval. The renderer asks before navigating or opening a chat.
 */
export function confirmPluginViewRequest(requestId: string): PluginViewConfirmResult {
  const entry = inFlight.get(requestId)
  if (!entry || entry.settled) {
    return { active: false, reason: 'expired' }
  }
  try {
    entry.assertActive?.()
  } catch {
    entry.revoke(pluginHostCallRevoked())
    return { active: false, reason: 'revoked' }
  }
  return { active: true }
}

/** Sends one view request to the window's renderer and waits for its matching reply. */
export function requestPluginViewFromRenderer(
  webContents: WebContents,
  body: PluginViewRequestBody,
  timeoutMs: number,
  options?: PluginViewRequestOptions
): Promise<PluginViewReply> {
  if (webContents.isDestroyed()) {
    return Promise.reject(new Error(PLUGIN_VIEW_RENDERER_UNAVAILABLE))
  }
  const requestId = randomUUID()
  return new Promise<PluginViewReply>((resolve, reject) => {
    const releases: (() => void)[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const finish = (outcome: { reply: PluginViewReply } | { error: Error }): void => {
      if (settled) {
        return
      }
      settled = true
      const entry = inFlight.get(requestId)
      if (entry) {
        entry.settled = true
        inFlight.delete(requestId)
      }
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      for (const release of releases) {
        release()
      }
      if ('reply' in outcome) {
        resolve(outcome.reply)
      } else {
        reject(outcome.error)
      }
    }
    inFlight.set(requestId, {
      settled: false,
      assertActive: options?.assertActive,
      revoke: (error) => finish({ error })
    })
    try {
      options?.assertActive?.()
    } catch {
      finish({ error: pluginHostCallRevoked() })
      return
    }
    if (options?.signal?.aborted) {
      finish({ error: abortError() })
      return
    }
    const onAbort = (): void => finish({ error: abortError() })
    if (options?.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true })
      releases.push(() => options.signal?.removeEventListener('abort', onAbort))
    }
    timer = setTimeout(
      () =>
        finish({ error: new Error('Orca did not answer in time; is its window still loading?') }),
      timeoutMs
    )
    timer.unref?.()
    const onReply = (event: IpcMainEvent, raw: unknown): void => {
      if (event.sender !== webContents) {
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
    try {
      // Why the deadline travels with opens: the renderer must stop before main times out.
      const timedOpen = body.kind === 'open-bot' || body.kind === 'open-workspace'
      webContents.send(
        PLUGIN_VIEW_REQUEST_CHANNEL,
        timedOpen && body.timeoutMs === undefined
          ? { ...body, requestId, timeoutMs }
          : { ...body, requestId }
      )
    } catch {
      onGone()
    }
  })
}
