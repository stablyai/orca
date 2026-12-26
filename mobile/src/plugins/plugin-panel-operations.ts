// What Host ⋯ › Plugins asks the desktop: the panels its plugins let a phone show, one panel's page
// and session, and that session's host calls. Plugins and their workers always run on the Mac.
import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { PLUGIN_ERROR_CODES } from '../../../src/shared/plugins/frames/plugin-protocol'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

const PanelSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  mobile: z.literal(true).optional().catch(undefined)
})

const PluginSchema = z.looseObject({
  pluginKey: z.string(),
  name: z.string(),
  status: z.string(),
  panels: z.array(PanelSchema).catch([])
})

export type PhonePluginPanel = { pluginKey: string; pluginName: string; id: string; title: string }

export const pluginListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'plugins.list',
    method: 'plugins.list',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('plugins', z.array(PluginSchema))
  })
)

export const pluginPanelEntryRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'plugins.readPanelEntry',
    method: 'plugins.readPanelEntry',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    // Null: the plugin was disabled, removed, or no longer lets a phone open this panel.
    read: rpcResultVariant(
      'plugin-panel-entry',
      z.looseObject({ html: z.string(), sessionToken: z.string() }).nullable()
    )
  })
)

// The desktop's `PluginHostCallOutcome`, checked here since it goes straight back to the frame.
const OutcomeSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({
    ok: z.literal(false),
    code: z.enum(PLUGIN_ERROR_CODES),
    error: z.string(),
    retryAfterMs: z.number().optional()
  })
])

export const pluginPanelAction = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'plugins.panelAction',
    method: 'plugins.panelAction',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('plugin-panel-action', z.looseObject({ outcome: OutcomeSchema }))
  })
)

/** Running or idle plugins' panels that set `mobile: true`, in the desktop's order. */
export function phonePanels(plugins: z.output<typeof PluginSchema>[]): PhonePluginPanel[] {
  return plugins
    .filter((plugin) => plugin.status === 'running' || plugin.status === 'idle')
    .flatMap((plugin) =>
      plugin.panels
        .filter((panel) => panel.mobile === true)
        .map((panel) => ({
          pluginKey: plugin.pluginKey,
          pluginName: plugin.name,
          id: panel.id,
          title: panel.title
        }))
    )
}
