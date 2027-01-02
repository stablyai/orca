// Keeps the host's MCP server list in step with the servers approved plugins add.
import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { botToolsPath } from '../../bots/tools/bot-tools-path'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import { pluginMcpServerTool } from '#shared/plugins/contributions/plugin-mcp-server-contribution'
import type { PluginChangeEvent } from '#shared/plugins/events/plugin-change-event'
import type { PluginActivationState } from '#shared/plugins/approval/plugin-consent-state'
import type { PluginMcpServers } from '../../mcp-servers/mcp-plugin-server-sync'
import { isPluginTurnedOff } from '../activation/plugin-activation-policy'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import { onPluginRemoved } from '../installation/plugin-removal-events'
import { teamDevelopmentPluginError } from '../installation/plugin-team-install-policy'
import type { PluginServiceOptions } from '../plugin-service-options'

const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 15 * 60_000

type PluginSource = {
  whenReady(): Promise<void>
  onChanged(listener: (event: PluginChangeEvent) => void): () => void
  getDiscovered(): readonly DiscoveredPlugin[]
  isApprovedPlugin(plugin: ValidDiscoveredPlugin): boolean
  activationState(plugin: ValidDiscoveredPlugin): PluginActivationState
  options: Pick<
    PluginServiceOptions,
    | 'getPluginConsents'
    | 'getDevPluginPaths'
    | 'isPluginSystemEnabled'
    | 'getDisabledPlugins'
    | 'getPluginKillListEntry'
  >
}

/**
 * Names the plugins whose files can't be read or used now (a half-saved manifest, a branch without
 * one, a build that emptied `dist`). A broken development folder no longer says which plugin it
 * holds, so this remembers it from the folder's last readable state.
 */
class UnreadablePlugins {
  private readonly keyByFolder = new Map<string, string>()
  private readonly seenKeys = new Set<string>()
  /** Plugins last approved from a development folder: an installed copy must not hold their entries. */
  private readonly devKeys = new Set<string>()
  /** Development folders that were never readable since Orca started. */
  private unnamedFolders: string[] = []
  private unnamedFolderUnloaded = false

  constructor(private readonly options: PluginSource['options']) {}

  /** Call for every discovery: the one before a folder broke is what names its plugin. */
  observe(discovered: readonly DiscoveredPlugin[]): void {
    const consents = this.options.getPluginConsents()
    for (const plugin of discovered) {
      if (!plugin.pluginKey) {
        continue
      }
      const matchedConsent =
        !isInvalidDiscoveredPlugin(plugin) &&
        consents[plugin.pluginKey] === plugin.consentFingerprint
      // Damaged or unapproved installed copies may share a key with an unnamed broken dev folder.
      if (plugin.isDev || matchedConsent) {
        this.seenKeys.add(plugin.pluginKey)
      }
      if (plugin.isDev) {
        this.keyByFolder.set(plugin.rootDir, plugin.pluginKey)
      }
      if (matchedConsent) {
        this.devKeys[plugin.isDev ? 'add' : 'delete'](plugin.pluginKey)
      }
    }
    const folders = new Set(discovered.flatMap((plugin) => (plugin.isDev ? [plugin.rootDir] : [])))
    this.unnamedFolderUnloaded ||= this.unnamedFolders.some((folder) => !folders.has(folder))
    this.unnamedFolders = [...folders].filter((folder) => !this.keyByFolder.has(folder))
  }

  /** The unreadable plugins that are still approved, turned on and, for a folder, loaded. */
  approvedKeys(discovered: readonly DiscoveredPlugin[]): {
    installed: Set<string>
    dev: Set<string>
  } {
    const consents = this.options.getPluginConsents()
    const loaded = new Set(this.options.getDevPluginPaths())
    const unreadable = discovered.filter(isInvalidDiscoveredPlugin)
    const devKeys = unreadable.flatMap(({ isDev, rootDir, pluginKey }) =>
      isDev && loaded.has(rootDir) ? (pluginKey ?? this.keyByFolder.get(rootDir) ?? []) : []
    )
    // Why every unseen one: nothing tells which of them a folder broken since before the start holds.
    // Unloading such a folder must end its sign-in, so from then on none of them is kept.
    if (!this.unnamedFolderUnloaded && this.unnamedFolders.some((folder) => loaded.has(folder))) {
      devKeys.push(...Object.keys(consents).filter((key) => !this.seenKeys.has(key)))
    }
    const installedKeys = unreadable.flatMap(({ isDev, pluginKey }) =>
      isDev || !pluginKey || this.devKeys.has(pluginKey) ? [] : pluginKey
    )
    const readable = new Set<string>()
    const readableDevOrMatched = new Set<string>()
    for (const plugin of discovered) {
      if (isInvalidDiscoveredPlugin(plugin)) {
        continue
      }
      readable.add(plugin.pluginKey)
      if (plugin.isDev || consents[plugin.pluginKey] === plugin.consentFingerprint) {
        readableDevOrMatched.add(plugin.pluginKey)
      }
    }
    const keep = (key: string, blocked: ReadonlySet<string>) =>
      key in consents && !blocked.has(key) && !isPluginTurnedOff(this.options, key)
    return {
      installed: new Set(installedKeys.filter((key) => keep(key, readable))),
      dev: new Set(
        devKeys.filter((key) => !teamDevelopmentPluginError(key) && keep(key, readableDevOrMatched))
      )
    }
  }
}

/**
 * Every server an enabled, approved plugin adds. A plugin whose recorded approval names an earlier
 * version (an update installs before its approval carries over or is asked for) is held, not
 * dropped, and so is an approved one that can't be read now; a disabled, blocked, uninstalled,
 * unloaded, revoked or unverified one adds nothing.
 */
function pluginMcpServers(service: PluginSource, unreadable: UnreadablePlugins): PluginMcpServers {
  const discovered = service.getDiscovered()
  const { installed: held, dev: heldDev } = unreadable.approvedKeys(discovered)
  const consents = service.options.getPluginConsents()
  const loaded = new Set(service.options.getDevPluginPaths())
  const declared = discovered.flatMap((plugin) => {
    if (isInvalidDiscoveredPlugin(plugin)) {
      return []
    }
    if (!service.isApprovedPlugin(plugin)) {
      if (
        service.activationState(plugin) === 'pending' &&
        plugin.pluginKey in consents &&
        (!plugin.isDev || loaded.has(plugin.rootDir))
      ) {
        ;(plugin.isDev ? heldDev : held).add(plugin.pluginKey)
      }
      return []
    }
    held.delete(plugin.pluginKey)
    heldDev.delete(plugin.pluginKey)
    return plugin.manifest.contributes.mcpServers.map((contribution) => ({
      pluginKey: plugin.pluginKey,
      pluginName: plugin.manifest.name,
      server: pluginMcpServerTool(contribution),
      ...(plugin.isDev ? { dev: true } : {})
    }))
  })
  return { declared, held, heldDev }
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
  const unreadable = new UnreadablePlugins(service.options)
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
        const plugins = pluginMcpServers(service, unreadable)
        if (
          plugins.declared.length === 0 &&
          plugins.held.size === 0 &&
          (plugins.heldDev?.size ?? 0) === 0 &&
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
    unreadable.observe(service.getDiscovered())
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
