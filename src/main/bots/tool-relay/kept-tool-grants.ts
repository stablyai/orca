// The current bots, for judging the grants a daemon start hands back for the agents it kept, and the
// startup trigger that serves those daemon starts' fronts. Light on purpose: the relay itself loads
// only when a daemon start says it keeps an agent's grants, or a chat launches.
import type { Bot } from '#shared/bot-types'
import { resolveBotHostMcpSetting } from '#shared/mcp-servers/bot-host-mcp-setting'
import { botHomeFolder } from '../workspaces/bot-home'
import { readMcpUseInAllBots } from '../../mcp-servers/mcp-host-list-file-reads'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import {
  MCP_HOST_LIST_RELAY_OWNER,
  verifiedRelayFolders,
  type RelayFolders
} from './bot-tool-relay-grants'

export type KeptToolGrantsConfig = {
  /** The current bots; null while they can't be read (a kept grant's own folders are used then). */
  bots: () => readonly Pick<Bot, 'id' | 'folder' | 'hostMcpServers'>[] | null
}

let config: KeptToolGrantsConfig | null = null
let serving: Promise<boolean> | null = null
let needed = false

/** Desktop startup, where agents can outlive the app; elsewhere nothing is kept. */
export function configureKeptToolGrants(installed: KeptToolGrantsConfig): void {
  config = installed
}

/** Reads the host-wide "Use in all bots" default asynchronously before adopting kept grants. */
export function readKeptGrantHostMcpDefault(): Promise<boolean> {
  return readMcpUseInAllBots()
}

/**
 * Each owner's reach from the current config, read once for a whole serve reply: null for a bot
 * that no longer exists, undefined while the bots can't be read.
 */
export function keptGrantOwnerFolders(
  hostDefault = false
): (owner: string) => RelayFolders | null | undefined {
  const bots = config?.bots()
  if (!bots) {
    return (owner) =>
      owner === MCP_HOST_LIST_RELAY_OWNER
        ? verifiedRelayFolders({ host: mcpHostListFolder() })
        : undefined
  }
  const byId = new Map(bots.map((bot) => [bot.id, bot]))
  return (owner) => {
    if (owner === MCP_HOST_LIST_RELAY_OWNER) {
      return verifiedRelayFolders({ host: mcpHostListFolder() })
    }
    const bot = byId.get(owner)
    if (!bot) {
      return null
    }
    return verifiedRelayFolders({
      bot: botHomeFolder(bot),
      ...(resolveBotHostMcpSetting(bot.hostMcpServers, hostDefault).enabled
        ? { host: mcpHostListFolder() }
        : {})
    })
  }
}

/** A daemon start keeps some agent's grants: every start's front is served, once per run. */
export function serveKeptToolGrants(listed?: Iterable<{ toolGrants?: true }>): void {
  if (listed && ![...listed].some((info) => info.toolGrants)) {
    return
  }
  needed = true
  if (!config) {
    return
  }
  serving ??= import('./bot-tool-relay')
    .then(({ botToolRelay }) => botToolRelay.kept.serveFronts())
    .then((ok) => {
      if (!ok) {
        serving = null
      }
      return ok
    })
    .catch((error: unknown) => {
      serving = null
      console.warn('[bot-tool-relay] kept agents’ fronts could not be served', error)
      return false
    })
}

/** True when no daemon relays needed kept grants, or every front finished serving cleanly. */
export async function keptToolGrantsReady(): Promise<boolean> {
  if (!needed) {
    return true
  }
  if (!serving && config) {
    serveKeptToolGrants()
  }
  return serving ? await serving : false
}
