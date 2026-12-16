import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import type { DesktopPick } from '../../../../shared/plugins/workers/plugin-host-api-desktop'
import { PluginHostCallError, type PluginHostCallScope } from './plugin-host-call-scope'
import { bind, type PluginHostMethodContext } from './plugin-host-method-bind'

export type PluginDesktopCommands = {
  availability(): Promise<{ shortcut: boolean; pick: boolean; floatingPanel: boolean }>
  pick(key: string, token: string, scope: PluginHostCallScope): Promise<DesktopPick>
  showPanel(key: string, token: string, panelId: string, scope: PluginHostCallScope): Promise<void>
}

export type PluginDesktopController = PluginDesktopCommands & {
  menu(senderId: number, key: string, command: string): Promise<void>
  revoke(key: string): void
  dispose(): void
}

function requireDesktop({ services }: PluginHostMethodContext): PluginDesktopCommands {
  const commands = services.desktop?.commands
  if (!commands) {
    throw new PluginHostCallError('unavailable', 'Requires the local Orca desktop')
  }
  return commands
}

export const PLUGIN_DESKTOP_HANDLERS = {
  'desktop.availability': bind(
    PLUGIN_HOST_API['desktop.availability'],
    async (_, { services }) =>
      services.desktop?.commands?.availability() ?? {
        shortcut: false,
        pick: false,
        floatingPanel: false
      }
  ),
  'desktop.pick': bind(PLUGIN_HOST_API['desktop.pick'], async ({ activation }, ctx) =>
    requireDesktop(ctx).pick(ctx.pluginId, activation, ctx.scope)
  ),
  'desktop.showPanel': bind(
    PLUGIN_HOST_API['desktop.showPanel'],
    async ({ activation, panelId }, ctx) => {
      await requireDesktop(ctx).showPanel(ctx.pluginId, activation, panelId, ctx.scope)
      return { opened: true as const }
    }
  )
}
