// The current bots, for judging the grants a daemon start hands back for the agents it kept, and the
// startup trigger that serves those daemon starts' fronts. Light on purpose: the relay itself loads
// only when a daemon start says it keeps an agent's grants, or a chat launches.
import type { Bot } from '../../../shared/bot-types'
import { isNewerDaemonRelayClient } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { botHomeFolder } from '../bot-home'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import { areKeptProviderRelaysListed } from '../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'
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

/**
 * Each owner's reach from the current config, read once for a whole serve reply: null for a bot
 * that no longer exists, undefined while the bots can't be read.
 */
export function keptGrantOwnerFolders(): (owner: string) => RelayFolders | null | undefined {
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
      ...(bot.hostMcpServers ? { host: mcpHostListFolder() } : {})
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

/** True when all daemon starts answered relay listing and any kept tool grants finished serving. */
export async function areKeptSharedToolCallersReady(): Promise<boolean> {
  const route = providerRelayRoute()
  if (!route) {
    return true
  }
  const clients = await route.all().catch(() => null)
  if (!clients || clients.some((c) => isNewerDaemonRelayClient(c))) {
    return false
  }
  if (!(await areKeptProviderRelaysListed(() => Promise.resolve(clients)))) {
    return false
  }
  return !needed || (serving ? await serving : false)
}
