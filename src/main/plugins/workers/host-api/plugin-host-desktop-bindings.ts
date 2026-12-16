import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import type { DesktopPick } from '../../../../shared/plugins/workers/plugin-host-api-desktop'
import { PluginHostCallError, type PluginHostCallScope } from './plugin-host-call-scope'
import {
  bind,
  bindReserved,
  type PluginHostMethodContext,
  type ReservedHostCall
} from './plugin-host-method-bind'

export type PluginDesktopCommands = {
  availability(): Promise<{ shortcut: boolean; pick: boolean; floatingPanel: boolean }>
  panelLoadFailed(key: string, instanceId: string): boolean
  reservePick(key: string, token: string, scope: PluginHostCallScope): ReservedHostCall<DesktopPick>
  reservePanel(
    key: string,
    token: string,
    panelId: string,
    scope: PluginHostCallScope
  ): ReservedHostCall<{ opened: true; instanceId: string }>
}

export type PluginDesktopController = PluginDesktopCommands & {
  menu(senderId: number, key: string, command: string): Promise<void>
  forgetShortcuts(key: string): void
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
  'desktop.pick': bindReserved(PLUGIN_HOST_API['desktop.pick'], ({ activation }, ctx) =>
    requireDesktop(ctx).reservePick(ctx.pluginId, activation, ctx.scope)
  ),
  'desktop.panelLoadFailed': bind(
    PLUGIN_HOST_API['desktop.panelLoadFailed'],
    async ({ instanceId }, ctx) => ({
      failed: requireDesktop(ctx).panelLoadFailed(ctx.pluginId, instanceId)
    })
  ),
  'desktop.showPanel': bindReserved(
    PLUGIN_HOST_API['desktop.showPanel'],
    ({ activation, panelId }, ctx) =>
      requireDesktop(ctx).reservePanel(ctx.pluginId, activation, panelId, ctx.scope)
  )
}
