import { PLUGIN_CHAT_APPS_ENABLED } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import type { PluginService } from '../plugin-service'
import type { PluginWorkerChatHandle } from '../workers/parent-process/plugin-host-process-types'

/** A chat app whose plugin runs now. A new process of the plugin has a new `chat`. */
export type RunningChatApp = {
  chat: PluginWorkerChatHandle
  name: string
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

export function runningChatApp(pluginKey: string, app: string): RunningChatApp | null {
  const chat = service?.runningWorker(pluginKey)?.chat
  const entry = service
    ?.findApprovedPlugin(pluginKey, true)
    ?.manifest.contributes.chatApps?.find(({ id }) => id === app)
  if (!chat || !entry) {
    return null
  }
  const plain = new Set(entry.fields?.filter(({ secret }) => !secret).map(({ key }) => key))
  return { chat, name: entry.name, secretKeys: (keys) => keys.filter((key) => !plain.has(key)) }
}

export function logChatApp(pluginKey: string, line: string): void {
  service?.captureLog(pluginKey)('warn', line)
}
