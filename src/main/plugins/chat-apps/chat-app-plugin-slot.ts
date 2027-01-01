import type { ConnectorPluginApp } from '#shared/connector-bot-plugin-contract'
import { PLUGIN_CHAT_APPS_ENABLED } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import type { PluginPanelRequest } from '../panels/plugin-panel-bridge'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'
import type { PluginService } from '../plugin-service'
import type { PluginWorkerChatHandle } from '../workers/parent-process/plugin-host-process-types'

/** A chat app whose plugin runs now. A new process of the plugin has a new `chat`. */
export type RunningChatApp = {
  chat: PluginWorkerChatHandle
  name: string
  /** Another one after each update. */
  version: string
  /** Keys of the login that are secret. */
  secretKeys: (loginKeys: readonly string[]) => string[]
}

let service: PluginService | null = null
let stopWatching: (() => void) | null = null
const listeners = new Set<() => void>()

/** The plugin service comes and goes with the plugin system; the accounts outlive it. */
export function bindChatAppPlugins(next: PluginService | null): void {
  if (!PLUGIN_CHAT_APPS_ENABLED) {
    return
  }
  stopWatching?.()
  service = next
  stopWatching = next?.onChanged(notify) ?? null
  notify()
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Runs whenever a plugin may have started, stopped or changed. */
export function onChatAppPluginsChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The chat apps of every plugin that is turned on, also while it starts. */
export function listChatApps(): ConnectorPluginApp[] {
  return (service?.getDiscovered() ?? []).flatMap(({ pluginKey = '' }) =>
    (service?.findApprovedPlugin(pluginKey, true)?.manifest.contributes.chatApps ?? []).map(
      ({ id, name, fields = [], connectorPanelId }) => ({
        pluginKey,
        app: id,
        name,
        fields,
        ...(connectorPanelId ? { connectorPanelId } : {})
      })
    )
  )
}

export async function requestChatAppPanel(request: PluginPanelRequest) {
  const plugin = service?.findApprovedPlugin(request.pluginKey, true)
  if (
    !service ||
    !plugin?.manifest.contributes.chatApps?.some(
      (app) => app.connectorPanelId === request.caller.contributionId
    )
  ) {
    throw new PluginHostCallError('unavailable', 'This connector panel is not available.')
  }
  return service.panelBridge.request(request)
}

export function runningChatApp(pluginKey: string, app: string): RunningChatApp | null {
  const chat = service?.runningWorker(pluginKey)?.chat
  const plugin = service?.findApprovedPlugin(pluginKey, true)
  const entry = plugin?.manifest.contributes.chatApps?.find(({ id }) => id === app)
  if (!chat || !plugin || !entry) {
    return null
  }
  const plain = new Set(entry.fields?.filter(({ secret }) => !secret).map(({ key }) => key))
  return {
    chat,
    name: entry.name,
    version: plugin.devRevision ?? plugin.consentFingerprint,
    secretKeys: (keys) => keys.filter((key) => !plain.has(key))
  }
}

/** Whether the plugin has this app, and runs or starts again by itself: not one that is turned off or
 *  refused. */
export function chatAppStaysOn(pluginKey: string, app: string): boolean {
  return (
    listChatApps().some((each) => each.pluginKey === pluginKey && each.app === app) &&
    !!service &&
    service.activationError(pluginKey) === null &&
    service.workerState(pluginKey).state !== 'errored'
  )
}

export function logChatApp(pluginKey: string, line: string): void {
  service?.captureLog(pluginKey)('warn', line)
}
