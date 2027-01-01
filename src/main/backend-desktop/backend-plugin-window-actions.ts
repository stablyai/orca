import type { PluginWindowAction } from '../plugins/plugin-desktop-snapshot'
import {
  confirmationWindow,
  installPluginDesktopFrameServices
} from '../plugins/panels/desktop-actions/plugin-frame-desktop-services'
import { canConfirmInWindow } from '../plugins/consent/plugin-action-confirmation'
import {
  PluginHostCallError,
  pluginHostCallRevoked,
  type PluginHostCallScope
} from '../plugins/workers/host-api/plugin-host-call-scope'
import { windowOfSender, isAppWindowRendererCrashed } from '../window/app-window-registry'

export async function runPluginWindowAction(
  action: PluginWindowAction,
  signal: AbortSignal | undefined,
  approved: () => boolean,
  pluginName?: string
) {
  const { pluginKey } = action
  function assertActive() {
    signal?.throwIfAborted()
    if (!approved()) {
      throw pluginHostCallRevoked()
    }
  }
  try {
    assertActive()
    if (action.kind === 'view') {
      const { requestPluginHostAction } =
        await import('../plugins/view/plugin-view-desktop-binding')
      assertActive()
      return await requestPluginHostAction(action.key, action.body)
    }
    const window = confirmationWindow(
      { callerWebContentsId: action.caller, assertActive },
      canConfirmInWindow
    )
    if (!window) {
      return 'unavailable'
    }
    const contents = window.webContents
    const frame = contents.mainFrame
    let remember = false
    let log: string | undefined
    const scope: PluginHostCallScope = {
      callerWebContentsId: contents.id,
      pluginName,
      signal,
      click: action.kind === 'external' ? action.click : undefined,
      log: (line) => {
        log = line
      },
      assertActive() {
        assertActive()
        const entry = windowOfSender(contents)
        if (
          !entry ||
          entry.trust !== 'full' ||
          isAppWindowRendererCrashed(entry) ||
          frame !== contents.mainFrame
        ) {
          throw new PluginHostCallError('unavailable', 'the window that made this call is gone')
        }
      }
    }
    scope.assertActive()
    const services = installPluginDesktopFrameServices(window, {
      granted: action.kind === 'external' && action.granted,
      remember: () => {
        remember = true
      }
    })
    if (action.kind === 'confirm') {
      return await services.confirm(pluginKey, action.subject, scope)
    }
    if (action.kind === 'save') {
      return await services.saveFile(pluginKey, action.input, scope)
    }
    if (action.kind === 'insert-chat-input') {
      return await services.insertChatInput(pluginKey, action.input, scope)
    }
    const result = await services.openExternal(pluginKey, action.url, scope)
    scope.assertActive()
    return { ...result, remember, log }
  } catch (error) {
    if (error instanceof PluginHostCallError) {
      return { code: error.code, message: error.message, retryAfterMs: error.retryAfterMs }
    }
    throw error
  }
}
