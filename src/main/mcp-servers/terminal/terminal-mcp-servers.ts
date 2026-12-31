// The servers a terminal pane of an agent gets from the host list, shaped for its CLI before relay
// addresses are filled in: saved env behind `orca mcp exec` on this host, and in WSL everything that
// needs Orca behind the guest's `orca`.
import { createHash } from 'node:crypto'
import { access } from 'node:fs/promises'
import type { BotToolServer } from '#shared/bot-tools'
import { mcpServerWorkspaceKeyOf } from '#shared/mcp-servers/mcp-servers'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { thisAppOrcaCliLauncher } from '../../cli/launchers/this-app-orca-cli-launcher'
import { mcpAgentFileEntry } from '../agent-files/mcp-agent-file-entry'
import { cmdShimArguments } from '../../windows/windows-cmd-shim-command'
import {
  mcpServerEntriesForLaunch,
  type McpHostListRead,
  type McpLaunchEntry
} from '../mcp-host-list-launch'
import { mcpHostListFolder } from '../mcp-host-list-folder'
import type { SessionMcpTools } from '../session-mcp-tools'
import {
  settleWslMountRoot,
  wslConnectServer,
  wslGuestOrcaLauncher,
  wslSavedEnvServer
} from './terminal-mcp-wsl-servers'

export type OfferedTerminalMcpTools = {
  tools: SessionMcpTools
  bridged: readonly BotToolServer[]
  relayedDigests: readonly (readonly [string, string])[]
}

/** What the pane runs: its delivered servers, the definitions behind its bridges and relayed servers'
 *  digests, without the servers skipped for it, whose edits it never sees. */
export function terminalMcpFingerprint(
  { tools, bridged, relayedDigests }: OfferedTerminalMcpTools,
  skipped?: readonly string[]
): string {
  const excluded = new Set(skipped)
  const kept = (name: string): boolean => !excluded.has(name)
  const servers = tools.servers.filter((server) => kept(server.name))
  const keptBridged = bridged.filter((server) => kept(server.name))
  const keptRelayedDigests = relayedDigests.filter(([name]) => kept(name))
  // 3-tuple keeps fingerprints recorded before relayed digests unchanged.
  const hashed =
    keptRelayedDigests.length > 0
      ? [servers, tools.env, keptBridged, keptRelayedDigests]
      : [servers, tools.env, keptBridged]
  return createHash('sha256').update(JSON.stringify(hashed)).digest('hex')
}

/** The `orca` launcher this host's terminals run, and the user data it names its Orca by; null when
 *  this host has none to run (a dev serve never installs one). */
export async function orcaCliLauncher(): Promise<{
  launcher: string
  userDataPath: string
} | null> {
  if (!hasAppEnvironment()) {
    return null
  }
  const userDataPath = getAppEnvironment().getPath('userData')
  const launcher = thisAppOrcaCliLauncher(userDataPath)
  const found = launcher
    ? await access(launcher).then(
        () => true,
        () => false
      )
    : false
  return launcher && found ? { launcher, userDataPath } : null
}

/**
 * A command server with saved env as `orca mcp exec <id>`: the CLI fetches the env from the running
 * Orca and execs the real command, so no saved value sits in the agent's config, argv or env.
 * `ORCA_USER_DATA_PATH` is named outright since agents start servers with a trimmed environment.
 */
function throughOrcaExec(
  entry: McpLaunchEntry,
  launch: { agent: string; workspaceId: string | null },
  cli: { launcher: string; userDataPath: string } | null
): BotToolServer | null {
  const { server } = entry
  if ('url' in server || Object.keys(server.env ?? {}).length === 0) {
    return server
  }
  if (!entry.id || !cli) {
    return null
  }
  const args = [
    'mcp',
    'exec',
    entry.id,
    '--agent',
    launch.agent,
    ...(launch.workspaceId ? ['--workspace', launch.workspaceId] : ['--outside-workspace'])
  ]
  // A dev build's Windows launcher is a .cmd, which Node-based agents can only start through cmd.
  const viaCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cli.launcher)
  return {
    name: server.name,
    command: viaCmd ? 'cmd' : cli.launcher,
    args: viaCmd ? ['/c', cli.launcher, ...cmdShimArguments(args)] : args,
    env: { ORCA_USER_DATA_PATH: cli.userDataPath }
  }
}

export type WslLaunch = { distro: string | null } | null

/**
 * The servers a pane of `agent` gets, shaped for a terminal. A command server Orca runs once for
 * every session stays as it is here: SessionMcpTools points the agent at it through the relay. In
 * WSL, every server that needs Orca goes through the guest's `orca` (terminal-mcp-wsl-servers.ts).
 */
export async function terminalServers(
  agent: string,
  workspaceId: string | null,
  wsl: WslLaunch,
  deps: { hostFolder?: string; hostListRead?: McpHostListRead }
): Promise<{
  folder: string
  servers: BotToolServer[]
  sharedProcesses: ReadonlyMap<string, string>
  bridged: BotToolServer[]
  relayedDigests: [string, string][]
}> {
  const folder = deps.hostFolder ?? mcpHostListFolder()
  const key = workspaceId ? mcpServerWorkspaceKeyOf(workspaceId) : null
  const { entries, sharedProcesses, digestOf, onDemandIds } = await mcpServerEntriesForLaunch(
    agent,
    { key },
    folder,
    deps.hostListRead
  )
  const shared = (server: BotToolServer): boolean => sharedProcesses.has(server.name)
  const savedEnv = (server: BotToolServer): boolean =>
    !('url' in server) && !shared(server) && Object.keys(server.env ?? {}).length > 0
  const relayed = (server: BotToolServer): boolean =>
    'url' in server ? server.credential !== undefined : shared(server)
  // A guest-only stdio command must still start in the distro, never on the Windows host.
  const onDemand = (server: BotToolServer): boolean =>
    onDemandIds.has(server.name) && (!wsl || 'url' in server || shared(server))
  const needsOrca = entries.some(
    ({ server }) => onDemand(server) || savedEnv(server) || (wsl && relayed(server))
  )
  const cli = wsl || !needsOrca ? null : await orcaCliLauncher()
  let resolvedWslDistro = wsl?.distro ?? null
  if (wsl && entries.length > 0) {
    // Guest paths (the launcher's here, the launch files' later) follow where this distro mounts
    // Windows drives, which it reports once per start.
    resolvedWslDistro = await settleWslMountRoot(wsl.distro)
  }
  const guest = wsl && needsOrca ? wslGuestOrcaLauncher(resolvedWslDistro) : null
  const wslLaunch = { agent, workspaceId, launcher: guest }
  const bridged: BotToolServer[] = []
  const relayedDigests: [string, string][] = []
  const directShared = new Map(sharedProcesses)
  const servers = entries.flatMap((entry) => {
    const { server } = entry
    if (entry.id && onDemand(server)) {
      directShared.delete(server.name)
      const bridge = wsl
        ? wslConnectServer(entry, wslLaunch)
        : cli && {
            name: server.name,
            ...mcpAgentFileEntry(cli, entry.id, agent, process.platform, workspaceId)
          }
      if (bridge) {
        relayedDigests.push([server.name, digestOf(server)])
      }
      return bridge ? [bridge] : []
    }
    const shaped = !wsl
      ? shared(server)
        ? server
        : throughOrcaExec(entry, { agent, workspaceId }, cli)
      : relayed(server)
        ? wslConnectServer(entry, wslLaunch)
        : savedEnv(server)
          ? wslSavedEnvServer(entry, wslLaunch)
          : server
    if (shaped && shaped !== server) {
      bridged.push(server)
    }
    // Only local agents hold a relay session; WSL's `orca mcp connect` bridge reconnects on its own.
    if (!wsl && shaped && relayed(server)) {
      relayedDigests.push([server.name, digestOf(server)])
    }
    return shaped ? [shaped] : []
  })
  // In WSL a shared server is already an `orca mcp connect` entry, not a relay address.
  return {
    folder,
    servers,
    sharedProcesses: wsl ? new Map() : directShared,
    bridged,
    relayedDigests
  }
}
