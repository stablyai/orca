import {
  PLUGIN_HOST_API,
  type PluginHostResult
} from '../../../../shared/plugins/workers/plugin-host-api'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import type { PluginHostCallScope } from './plugin-host-call-scope'

/** Opens a chat attachment store file of this computer or a paired server from a private copy. */
export type PluginAttachmentOpener = (
  pluginId: string,
  file: { hostId: string; path: string },
  scope: PluginHostCallScope
) => Promise<PluginHostResult<'attachment.open'>>

export const PLUGIN_ATTACHMENT_HANDLERS = {
  'attachment.open': bind(
    PLUGIN_HOST_API['attachment.open'],
    async (file, { pluginId, services, scope }) => {
      if (!services.desktop) {
        throw new Error('this method is only available in the Orca desktop app')
      }
      return services.desktop.openAttachment(pluginId, file, scope)
    }
  )
} satisfies Record<string, BoundPluginHostMethod>
