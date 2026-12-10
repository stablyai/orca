// Lightweight entrypoint for `orca mcp stdio-bridge`: avoids importing RuntimeClient or the HTTP/MCP
// SDK so wrapped Antigravity stdio MCP servers pay minimal startup cost.
import { runMcpCommandBridge, type McpCommandLaunchInput } from './mcp-command-launch'
import { cliCommand } from '../../shared/cli/invoked-cli-command'

export const MCP_STDIO_TARGET_ENV = 'ORCA_MCP_STDIO_TARGET'
const MAX_TARGET_CHUNKS = 128

function readEnvTarget(): McpCommandLaunchInput | null {
  let raw = process.env[MCP_STDIO_TARGET_ENV] ?? ''
  if (!raw) {
    const parts: string[] = []
    for (let i = 0; i < MAX_TARGET_CHUNKS; i += 1) {
      const chunk = process.env[`${MCP_STDIO_TARGET_ENV}_${i}`]
      if (chunk === undefined) {
        break
      }
      parts.push(chunk)
    }
    raw = parts.join('')
  }
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    const command = 'command' in parsed ? parsed.command : undefined
    const args = 'args' in parsed ? parsed.args : undefined
    const env = 'env' in parsed ? parsed.env : undefined
    if (
      typeof command !== 'string' ||
      !command ||
      !Array.isArray(args) ||
      !args.every((item): item is string => typeof item === 'string')
    ) {
      return null
    }
    const envRecord: Record<string, string> = {}
    if (typeof env === 'object' && env !== null && !Array.isArray(env)) {
      for (const [key, value] of Object.entries(env)) {
        if (typeof value === 'string') {
          envRecord[key] = value
        }
      }
    }
    return { command, args, env: envRecord }
  } catch {
    return null
  }
}

/** Runs `orca mcp stdio-bridge` from `ORCA_MCP_STDIO_TARGET` env or `[--] <command> [args...]`. */
export async function runMcpStdioBridge(argv: readonly string[], cwd: string): Promise<void> {
  let target = readEnvTarget()
  if (!target) {
    const [command, ...args] = argv[0] === '--' ? argv.slice(1) : argv
    if (!command) {
      process.stderr.write(`${cliCommand()} mcp stdio-bridge: missing command\n`)
      process.exitCode = 1
      return
    }
    target = { command, args, env: {} }
  }
  process.exitCode = await runMcpCommandBridge(target, cwd, {
    normalizeArrayItems: true,
    preserveUserDataPath: true
  })
}
