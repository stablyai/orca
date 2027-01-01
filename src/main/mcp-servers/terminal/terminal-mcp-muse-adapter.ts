// Muse's terminal: `-c mcp_servers.<name>=<json>` injects Orca's servers for one run without
// editing `~/.config/muse/settings.json`. Secret leaves (headers, env) use whole-value `${VAR}`
// placeholders so tokens and env values stay in the spawn environment and off argv.
import type { BotToolServer } from '#shared/bot-tools'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { RELAY_AUTHORIZATION } from './codex-terminal-mcp-args'
import {
  cliRefusal,
  NOT_PLAIN,
  platformOf,
  shimmed,
  skip,
  withArgs,
  type TerminalMcpAdapter
} from './terminal-mcp-delivery'

const MUSE_SERVER_NAME = /^[A-Za-z0-9_-]+$/
const MUSE_MCP_AUTH_ENV = 'ORCA_MUSE_MCP_AUTH'
const MUSE_CONFIG_OVERRIDE_KEY = /^(?:settings\.)?(?:mcp_servers|mcpServers)\.([^.=]+)(?:\.|=)/

/** Server names already passed via `-c` / `--config` on Muse's command line (Muse refuses clashes). */
export function museArgsMcpServerNames(tokens: readonly string[]): string[] {
  const names = new Set<string>()
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token === '--') {
      break
    }
    let value: string | undefined
    if (token === '-c' || token === '--config') {
      value = tokens[i + 1]
      i += 1
    } else if (token.startsWith('--config=')) {
      value = token.slice('--config='.length)
    } else if (token.startsWith('-c') && token.length > 2) {
      value = token.slice(2)
    }
    const name = value ? MUSE_CONFIG_OVERRIDE_KEY.exec(value)?.[1] : undefined
    if (name) {
      names.add(name)
    }
  }
  return [...names]
}

export function museTerminalMcpArgs(
  servers: readonly BotToolServer[],
  token: string | null,
  shell: AgentStartupShell
): {
  args: string[]
  env: Record<string, string>
  skipped: string[]
  unsupportedShell: boolean
} {
  // PowerShell 5.1 and cmd.exe strip or mangle double quotes inside JSON argv literals.
  if (shell === 'cmd' || shell === 'powershell') {
    return {
      args: [],
      env: {},
      skipped: servers.map((server) => server.name),
      unsupportedShell: true
    }
  }
  const args: string[] = []
  const env: Record<string, string> = {}
  const skipped: string[] = []
  let nextEnvIndex = 0
  const allocEnvRef = (value: string): string => {
    const varName = `ORCA_MUSE_MCP_ENV_${nextEnvIndex}`
    nextEnvIndex += 1
    env[varName] = value
    return `\${${varName}}`
  }

  for (const server of servers) {
    if (!MUSE_SERVER_NAME.test(server.name)) {
      skipped.push(server.name)
      continue
    }
    if ('url' in server) {
      const headerEntries = Object.entries(server.headers ?? {})
      const headers: Record<string, string> = {}
      let invalid = false
      for (const [name, value] of headerEntries) {
        if (name.toLowerCase() === 'authorization' && value === RELAY_AUTHORIZATION) {
          if (!token) {
            invalid = true
            break
          }
          env[MUSE_MCP_AUTH_ENV] = `Bearer ${token}`
          headers.Authorization = `\${${MUSE_MCP_AUTH_ENV}}`
        } else {
          headers[name] = allocEnvRef(value)
        }
      }
      if (invalid) {
        skipped.push(server.name)
        continue
      }
      const payload = {
        transport: 'streamable_http',
        url: server.url,
        ...(Object.keys(headers).length > 0 ? { headers } : {})
      }
      args.push('-c', `mcp_servers.${server.name}=${JSON.stringify(payload)}`)
      continue
    }

    const envEntries = Object.entries(server.env ?? {})
    const envRefs: Record<string, string> = {}
    for (const [key, value] of envEntries) {
      envRefs[key] = allocEnvRef(value)
    }
    const payload = {
      transport: 'stdio',
      command: server.command,
      args: server.args,
      ...(Object.keys(envRefs).length > 0 ? { env: envRefs } : {})
    }
    args.push('-c', `mcp_servers.${server.name}=${JSON.stringify(payload)}`)
  }

  return { args, env, skipped, unsupportedShell: false }
}

export const muse: TerminalMcpAdapter = {
  agent: 'muse',
  executables: ['muse'],
  // WSL launches skip guest config inspection, and Muse refuses `-c` overrides that collide with settings.json.
  wsl: false,
  async deliver(launch, executable) {
    const refused = await cliRefusal(
      launch,
      executable,
      { help: '--config <KEY=VALUE>' },
      'Update Muse to use Orca’s servers in its terminal'
    )
    if (refused) {
      return refused
    }
    const shaped = await shimmed(launch.servers, platformOf(launch))
    const { args, env, skipped, unsupportedShell } = museTerminalMcpArgs(
      shaped,
      launch.token,
      launch.shell
    )
    if (unsupportedShell) {
      return skip('Muse -c JSON overrides cannot be passed through Windows cmd or PowerShell')
    }
    if (args.length === 0) {
      return skip('none of its servers can be passed through Muse -c overrides')
    }
    const command = withArgs(launch, this.executables, args)
    return command
      ? {
          delivered: true,
          command,
          ...(Object.keys(env).length > 0 ? { env } : {}),
          tokenInEnv: false,
          ...(skipped.length > 0 ? { skipped } : {})
        }
      : skip(NOT_PLAIN)
  }
}
