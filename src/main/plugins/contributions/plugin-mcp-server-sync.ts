// Keeps the host's MCP server list in step with the servers approved plugins add.
import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { botToolsPath } from '../../bots/tools/bot-tools-path'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import { pluginMcpServerTool } from '../../../shared/plugins/contributions/plugin-mcp-server-contribution'
import type { PluginChangeEvent } from '../../../shared/plugins/events/plugin-change-event'
import type { PluginActivationState } from '../../../shared/plugins/approval/plugin-consent-state'
import type { PluginMcpServers } from '../../mcp-servers/mcp-plugin-server-sync'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import { onPluginRemoved } from '../installation/plugin-removal-events'

const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 15 * 60_000

type PluginSource = {
  whenReady(): Promise<void>
  onChanged(listener: (event: PluginChangeEvent) => void): () => void
  getDiscovered(): readonly DiscoveredPlugin[]
  isApprovedPlugin(plugin: ValidDiscoveredPlugin): boolean
  activationState(plugin: ValidDiscoveredPlugin): PluginActivationState
  options: { getPluginConsents(): Record<string, string> }
}

/**
 * Every server an enabled, approved plugin adds. A plugin whose recorded approval names an earlier
 * version (an update installs before its approval carries over or is asked for) is held, not
 * dropped; a disabled, blocked, uninstalled, revoked or unverified one adds nothing.
 */
export function pluginMcpServers(service: PluginSource): PluginMcpServers {
  const held = new Set<string>()
  const consents = service.options.getPluginConsents()
  const declared = service.getDiscovered().flatMap((plugin) => {
    if (isInvalidDiscoveredPlugin(plugin)) {
      return []
    }
    if (!service.isApprovedPlugin(plugin)) {
      if (service.activationState(plugin) === 'pending' && plugin.pluginKey in consents) {
        held.add(plugin.pluginKey)
      }
      return []
    }
    return plugin.manifest.contributes.mcpServers.map((contribution) => ({
      pluginKey: plugin.pluginKey,
      pluginName: plugin.manifest.name,
      server: pluginMcpServerTool(contribution)
    }))
  })
  return { declared, held }
}

async function hostListDirectoryMissing(): Promise<boolean> {
  try {
    // Guarded saves briefly move the file aside, but its directory stays in place.
    await stat(dirname(botToolsPath(mcpHostListFolder())))
    return false
  } catch (error) {
    // Only absence rules out stale entries. Other errors need the sync's retry path.
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
  }
}

/**
 * Syncs after each plugin refresh (startup's first one included) and uninstall; `changed` tells
 * clients when a sync wrote. One sync at a time: a request during one cancels its unwritten
 * snapshot, so a plugin disabled meanwhile is never written back, and runs once more after it.
 * The same plugin servers as the last settled sync skip the list, as after an appearance change.
 */
export function installPluginMcpServerSync(
  service: PluginSource,
  changed: () => void,
  log: (message: string) => void = console.warn
): () => void {
  let running: AbortController | null = null
  let again = false
  // Why retry: only plugin changes start a sync, so a failed removal would otherwise stay put.
  let failures = 0
  let retry: ReturnType<typeof setTimeout> | null = null
  let settled: string | null = null
  const sync = async (): Promise<void> => {
    if (retry) {
      clearTimeout(retry)
      retry = null
    }
    if (running) {
      again = true
      running.abort()
      return
    }
    try {
      do {
        again = false
        const run = new AbortController()
        running = run
        // Why after settling: mid-refresh nothing reads as approved, which would drop every server.
        await service.whenReady()
        const plugins = pluginMcpServers(service)
        if (
          plugins.declared.length === 0 &&
          plugins.held.size === 0 &&
          (await hostListDirectoryMissing())
        ) {
          settled = null
          failures = 0
          continue
        }
        try {
          const { pluginMcpServersVersion, syncPluginMcpServers } =
            await import('../../mcp-servers/mcp-plugin-server-sync')
          const version = await pluginMcpServersVersion(plugins)
          if (run.signal.aborted || version === settled) {
            continue
          }
          settled = null
          const result = await syncPluginMcpServers(plugins, { signal: run.signal })
          if (result.wrote) {
            changed()
          }
          if (result.settled) {
            settled = version
            failures = 0
          } else {
            settled = null
            if (!run.signal.aborted) {
              failures += 1
            }
          }
        } catch (error) {
          log(`[mcp-servers] could not sync plugin servers: ${String(error)}`)
          failures += 1
        }
      } while (again)
    } finally {
      running = null
    }
    if (failures > 0) {
      retry = setTimeout(
        () => void sync(),
        Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS)
      )
      retry.unref?.()
    }
  }
  // Why only content changes: worker starts and stops change nothing a plugin declares.
  const stopChanges = service.onChanged((event) => {
    if (event.contentPacksChanged) {
      void sync()
    }
  })
  const stopRemovals = onPluginRemoved(() => void sync())
  return () => {
    if (retry) {
      clearTimeout(retry)
    }
    stopChanges()
    stopRemovals()
  }
}
