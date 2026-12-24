// OpenCode's terminal: inline OPENCODE_CONFIG_CONTENT carries Orca's servers without overwriting
// entries the user already defined there.
import {
  isAgentExecutableToken,
  unwrapAgentCommandSlice
} from '../../../shared/agent-launch/startup/agent-executable-args'
import { tokenizeStartupCommand } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { findOptionOccurrence } from '../../../shared/cli/command-option-occurrence'
import { MCP_TOKEN_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { readOpenCodeInlineConfig } from '../../opencode/opencode-inline-config'
import { withOpenCodeStandaloneServer } from '../../opencode/opencode-private-server'
import {
  platformOf,
  shimmed,
  skip,
  withTokenReference,
  type TerminalMcpAdapter
} from './terminal-mcp-delivery'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const opencode: TerminalMcpAdapter = {
  agent: 'opencode',
  executables: ['opencode', 'opencode2'],
  wsl: true,
  async deliver(launch, executable) {
    const given =
      launch.env.OPENCODE_CONFIG_CONTENT ??
      (launch.wsl || launch.envToDelete?.includes('OPENCODE_CONFIG_CONTENT')
        ? undefined
        : process.env.OPENCODE_CONFIG_CONTENT)
    const config = readOpenCodeInlineConfig(given)
    if (!config || (config.mcp !== undefined && !isRecord(config.mcp))) {
      // JSONC or anything else a rewrite would lose: the user's inline config stays as it is.
      return skip('its OPENCODE_CONFIG_CONTENT isn’t plain JSON')
    }
    const isV2 =
      launch.env.ORCA_OPENCODE_PLUGIN_API === 'v2' ||
      isAgentExecutableToken(executable, ['opencode2'])
    const existingMcp = isRecord(config.mcp) ? config.mcp : {}
    if (isV2 && existingMcp.servers !== undefined && !isRecord(existingMcp.servers)) {
      return skip('its OPENCODE_CONFIG_CONTENT isn’t plain JSON')
    }
    // 2.x nests servers under `mcp.servers`; 1.x keys them straight under `mcp` (a 1.x server named
    // "servers" carries its own string `type`).
    const existingNested =
      isRecord(existingMcp.servers) && typeof existingMcp.servers.type !== 'string'
        ? existingMcp.servers
        : null
    const useV2Schema = isV2 || existingNested !== null
    const ownServers = useV2Schema ? (existingNested ?? {}) : existingMcp
    const shaped = await shimmed(
      launch.servers.map((server) => withTokenReference(server, `{env:${MCP_TOKEN_ENV}}`)),
      platformOf(launch)
    )
    const skipped: string[] = []
    const mcp = Object.fromEntries(
      shaped.flatMap((server): [string, unknown][] => {
        const flatEntry = Object.hasOwn(existingMcp, server.name) ? existingMcp[server.name] : null
        if (
          Object.hasOwn(ownServers, server.name) ||
          (useV2Schema && isRecord(flatEntry) && typeof flatEntry.type === 'string')
        ) {
          skipped.push(server.name)
          return []
        }
        return [
          [
            server.name,
            'url' in server
              ? {
                  type: 'remote',
                  url: server.url,
                  ...(server.headers ? { headers: server.headers } : {}),
                  ...(useV2Schema ? {} : { enabled: true })
                }
              : {
                  type: 'local',
                  command: [server.command, ...server.args],
                  ...(server.env ? { environment: server.env } : {}),
                  ...(useV2Schema ? {} : { enabled: true })
                }
          ]
        ]
      })
    )
    // OpenCode 2 reads its config when its background server starts, so a terminal joining a running
    // one would never see this; a private server of its own does.
    let command = launch.command
    if (isV2) {
      const slice = unwrapAgentCommandSlice(launch.command, launch.shell)
      const inner = launch.command.slice(slice.start, slice.end)
      const standaloneInner = withOpenCodeStandaloneServer(inner, launch.shell)
      command = `${launch.command.slice(0, slice.start)}${standaloneInner}${launch.command.slice(slice.end)}`
      const parsed = tokenizeStartupCommand(standaloneInner, launch.shell)
      const hasStandalone =
        parsed.ok && Boolean(findOptionOccurrence(parsed.tokens, ['--standalone'], true))
      if (!hasStandalone) {
        const hasServer =
          parsed.ok && Boolean(findOptionOccurrence(parsed.tokens, ['--server'], true))
        return skip(
          hasServer
            ? 'its OpenCode 2 command names a server of its own'
            : 'its OpenCode 2 command can’t take --standalone'
        )
      }
    }
    const nextMcp = useV2Schema
      ? { ...existingMcp, servers: { ...ownServers, ...mcp } }
      : { ...ownServers, ...mcp }
    return {
      delivered: true,
      command,
      env: {
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, mcp: nextMcp })
      },
      tokenInEnv: true,
      ...(skipped.length > 0 ? { skipped } : {})
    }
  }
}
