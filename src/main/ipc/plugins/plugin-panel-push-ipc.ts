import { ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { panelSessionTokenSchema } from '../../../shared/plugins/frames/plugin-frame-bridge'
import type { PluginService } from '../../plugins/plugin-service'
import { addFanoutListener } from '../../runtime/events/event-listener-fanout'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { rendererPanelOwner } from './plugin-panel-owner-key'

const panelPushArgsSchema = lazyZodSchema(() =>
  z.object({ sessionToken: panelSessionTokenSchema }).strict()
)

/** main → renderer: one open panel's worker posts, events and data changes. */
export const PLUGIN_PANEL_PUSH_CHANNEL = 'plugins:panelPush'

/**
 * Desktop push channel per open panel session. It closes by itself when the session ends (the
 * window navigates or reloads, the plugin goes away); the renderer closes it when its last frame
 * for that session unmounts.
 */
export function registerPluginPanelPushHandlers(
  pluginService: PluginService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const pushes = new Map<string, { stop: () => void; releaseDestroyed: () => void }>()
  const openGenerations = new Map<string, number>()
  ipc.handle('plugins:openPanelPush', async (event, args: unknown): Promise<boolean> => {
    await pluginService.whenReady()
    const parsed = panelPushArgsSchema.safeParse(args)
    const { sender } = event
    const session = parsed.success
      ? pluginService.panels.sessionCaller(rendererPanelOwner(sender.id), parsed.data.sessionToken)
      : null
    if (!parsed.success || !session) {
      return false
    }
    const { sessionToken } = parsed.data
    const key = `${sender.id}\0${sessionToken}`
    const generation = (openGenerations.get(key) ?? 0) + 1
    openGenerations.set(key, generation)
    const stop = await pluginService.panelBridge.open(
      session.caller,
      session.pluginKey,
      (push) => {
        if (!sender.isDestroyed()) {
          sender.send(PLUGIN_PANEL_PUSH_CHANNEL, { sessionToken, push })
        }
      },
      // Why: per-window events (`workspace.changed`) reach a panel by the window that draws it.
      sender.id
    )
    if (
      sender.isDestroyed() ||
      openGenerations.get(key) !== generation ||
      !pluginService.panels.sessionCaller(rendererPanelOwner(sender.id), sessionToken)
    ) {
      stop()
      return false
    }
    const existing = pushes.get(key)
    existing?.stop()
    pushes.set(key, {
      stop,
      releaseDestroyed:
        existing?.releaseDestroyed ??
        addFanoutListener(sender, 'destroyed', () => {
          openGenerations.delete(key)
          pushes.delete(key)
        })
    })
    return true
  })
  ipc.handle('plugins:closePanelPush', (event, args: unknown): void => {
    const parsed = panelPushArgsSchema.safeParse(args)
    if (parsed.success) {
      const key = `${event.sender.id}\0${parsed.data.sessionToken}`
      openGenerations.delete(key)
      const push = pushes.get(key)
      pushes.delete(key)
      push?.releaseDestroyed()
      push?.stop()
    }
  })
}
