import { isChatAppTakenBack } from '../../chat-apps/chat-app-approval'
import type { ValidDiscoveredPlugin } from '../../discovery/plugin-discovery'

/**
 * Terminals each plugin opened itself (`terminal.create`, `agent.launch`), which it may close
 * wherever they are. Cleared when the plugin is disabled or removed, so a re-enabled or reinstalled
 * plugin starts with none. Not when a process exits: a sleeping agent goes on in the same terminal.
 */

const openedByPlugin = new Map<string, Set<string>>()

export function recordPluginOpenedTerminal(pluginId: string, terminalId: string): void {
  const opened = openedByPlugin.get(pluginId) ?? new Set<string>()
  opened.add(terminalId)
  openedByPlugin.set(pluginId, opened)
}

export function isPluginOpenedTerminal(pluginId: string, terminalId: string): boolean {
  return openedByPlugin.get(pluginId)?.has(terminalId) === true
}

export function forgetPluginOpenedTerminal(pluginId: string, terminalId: string): void {
  openedByPlugin.get(pluginId)?.delete(terminalId)
}

export function clearPluginOpenedTerminals(pluginId: string): void {
  openedByPlugin.delete(pluginId)
}

type PluginApprovalSource = {
  onChanged(listener: () => void): () => void
  findApprovedPlugin(pluginKey: string, allowRefreshPause?: boolean): unknown
  findValidPlugin(pluginKey: string): ValidDiscoveredPlugin | null
}

/** Forgets a plugin's terminals once it is disabled, loses consent or is removed: each notifies a
 *  change. Why not on worker stop: an event-driven worker is reaped and restarted between events,
 *  and must still close what it opened. Closes them if Orca took back the version that opened them. */
export function installPluginOpenedTerminalPruning(
  service: PluginApprovalSource,
  close: (terminalId: string) => Promise<unknown>
): () => void {
  return service.onChanged(() => {
    for (const [pluginKey, terminals] of openedByPlugin) {
      if (service.findApprovedPlugin(pluginKey, true) !== null) {
        continue
      }
      openedByPlugin.delete(pluginKey)
      if (isChatAppTakenBack(service.findValidPlugin(pluginKey))) {
        // One that is closed already is what we want.
        terminals.forEach((terminalId) => void close(terminalId).catch(() => undefined))
      }
    }
  })
}
