import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginCommandAliasActionId } from '../../../shared/plugins/contributions/plugin-command-actions'
import { errorMessage } from '../../../shared/errors/error-message'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'
import { PANEL_TOAST_ACCEPT_MS, type PanelToast } from '../../../shared/plugins/panel-toast'

/** What a plugin's `editor.open`, `commands.run` and `panel.toast` ask of Orca's window. */
export type PluginHostRendererActions = {
  openFile(worktreeId: string, relativePath: string): Promise<void>
  runAction(action: PluginCommandAliasActionId): Promise<void>
  openFolderWorkspace(folderWorkspaceId: string): Promise<void>
  /** False when no window, no open panel, or the panel is not on screen. */
  toastPanel(input: {
    pluginKey: string
    panelId: string
    /** The loaded frame that asked; a successor frame must not receive its notice. */
    panelInstanceId: string
    toast: PanelToast
    /** The panel's window. A notice never falls back to the main window. */
    callerWebContentsId?: number
  }): Promise<{ shown: boolean }>
}

/** Sends one request to a window's renderer; null when there is no window to ask. `target`
 *  names the calling panel's window for `panel.toast`; the other requests go to the main window. */
export type PluginHostRendererRequest = (
  body: PluginViewRequestBody,
  target?: { callerWebContentsId?: number }
) => Promise<PluginViewReply> | null

// Set by the desktop app's view binding (Electron stays out of this module); null in headless serve.
let request: PluginHostRendererRequest | null = null

export function setPluginHostRendererRequest(next: PluginHostRendererRequest | null): void {
  request = next
}

async function ask(body: PluginViewRequestBody): Promise<void> {
  const pending = request?.(body) ?? null
  if (!pending) {
    throw new PluginHostCallError('unavailable', 'Orca has no window open to do this in')
  }
  const reply = await pending.catch((error: unknown) => {
    throw new PluginHostCallError('unavailable', errorMessage(error))
  })
  if (!reply.ok) {
    const unavailable =
      reply.code === PLUGIN_VIEW_NO_WORKSPACE_CODE || reply.code === 'action_unavailable'
    throw new PluginHostCallError(unavailable ? 'unavailable' : 'action_failed', reply.message)
  }
}

export function getPluginHostRendererActions(): PluginHostRendererActions | null {
  return request
    ? {
        openFile: (worktreeId, relativePath) =>
          ask({ kind: 'open-file', worktreeId, relativePath }),
        runAction: (action) => ask({ kind: 'run-action', action }),
        openFolderWorkspace: (folderWorkspaceId) =>
          ask({ kind: 'open-folder-workspace', folderWorkspaceId }),
        toastPanel: async (input) => {
          const { callerWebContentsId, panelInstanceId, ...body } = input
          const pending =
            request?.(
              {
                kind: 'panel-toast',
                ...body,
                instanceId: panelInstanceId,
                deadline: Date.now() + PANEL_TOAST_ACCEPT_MS
              },
              { callerWebContentsId }
            ) ?? null
          if (!pending) {
            return { shown: false }
          }
          // Why not `ask`: a toast is optional feedback, and a timeout or a closing panel is
          // reported as `shown: false`, not as a failed host call.
          return pending.then(
            (reply) => ({ shown: reply.ok }),
            () => ({ shown: false })
          )
        }
      }
    : null
}
