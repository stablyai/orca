import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import type {
  PluginChatDraftAttachment,
  PluginChatDraftQuote
} from '../../../../shared/plugins/workers/plugin-host-api-chat-draft'
import type {
  PluginActionConfirmation,
  PluginConfirmationSubject
} from '../../consent/plugin-confirmation-subject'
import { PluginHostCallError, type PluginHostCallScope } from './plugin-host-call-scope'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'

/** Desktop-only sinks for frame methods and host confirmations; absent in headless serve. */
export type PluginDesktopFrameServices = {
  /** Asks the person in the calling frame's window, else Orca's focused or first window. */
  confirm(
    pluginId: string,
    subject: PluginConfirmationSubject,
    scope: PluginHostCallScope
  ): Promise<PluginActionConfirmation>
  openExternal(
    pluginId: string,
    url: string,
    scope: PluginHostCallScope
  ): Promise<{ opened: boolean; reason?: 'cancelled' | 'consent-unavailable' }>
  /** False when the person cancelled the dialog. */
  saveFile(
    pluginId: string,
    input: { suggestedName?: string; mimeType?: string; data: string | ArrayBuffer | Uint8Array },
    scope: PluginHostCallScope
  ): Promise<boolean>
  /** Hands sanitized quotes/attachments to the calling window's native chat draft or picker. */
  insertChatDraft(
    pluginId: string,
    input: {
      text?: string
      quotes?: readonly PluginChatDraftQuote[]
      attachments?: readonly PluginChatDraftAttachment[]
      target?: 'active' | 'pick'
      workspaceId?: string
    },
    surface: 'panel' | 'editor',
    scope: PluginHostCallScope
  ): Promise<{ delivered: boolean; mode: 'draft' | 'picker'; attachmentsAttached: number }>
}

function requireDesktop(
  desktop: PluginDesktopFrameServices | null | undefined
): PluginDesktopFrameServices {
  if (!desktop) {
    throw new Error('this method is only available in the Orca desktop app')
  }
  return desktop
}

const api = PLUGIN_HOST_API

export const PLUGIN_DESKTOP_FRAME_HANDLERS = {
  'shell.openExternal': bind(
    api['shell.openExternal'],
    async ({ url }, { pluginId, services, scope }) =>
      requireDesktop(services.desktop).openExternal(pluginId, url, scope)
  ),
  'files.saveAs': bind(api['files.saveAs'], async (params, { pluginId, services, scope }) => {
    const saved = await requireDesktop(services.desktop).saveFile(pluginId, params, scope)
    return { status: saved ? ('saved' as const) : ('cancelled' as const) }
  }),
  'chat.insertDraft': bind(
    api['chat.insertDraft'],
    async (params, { pluginId, surface, services, scope }) => {
      if (surface !== 'panel' && surface !== 'editor') {
        throw new PluginHostCallError(
          'not_permitted',
          'only an open panel or custom editor can call this'
        )
      }
      return requireDesktop(services.desktop).insertChatDraft(pluginId, params, surface, scope)
    }
  )
} satisfies Record<string, BoundPluginHostMethod>
