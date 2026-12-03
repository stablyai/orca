// Prepares a command MCP server's executable path and environment for `orca mcp connect` and
// `orca mcp exec`: strips Orca/Electron launcher vars, restores moved Node options, overlays
// server env case-insensitively on Windows, resolves shims, and pairs sibling Node on PATH.
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import {
  isSpawnableCommand,
  pathEnvRelativeTo,
  resolveCliCommand,
  withCliRuntimeOnPath
} from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { overlayEnvironmentVariables } from '../../shared/shell/launch/environment-overlay'
import { pipeNormalizedStdioMcp } from './mcp-stdio-schema-proxy'

export type McpCommandLaunchInput = {
  command: string
  args: string[]
  env: Record<string, string>
}

// What Orca's launchers set or move aside to run this CLI under Electron; the server gets the
// environment the agent started it with instead.
const LAUNCHER_ENV = new Set([
  'ORCA_USER_DATA_PATH',
  'ELECTRON_RUN_AS_NODE',
  'BUN_BE_BUN',
  'ORCA_APP_EXECUTABLE',
  'ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT',
  'ORCA_NODE_OPTIONS',
  'ORCA_NODE_REPL_EXTERNAL_MODULE',
  'ORCA_CLI_HANDOFF',
  'ORCA_CLI_ELECTRON_EXECUTABLE',
  'ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER'
])
const LAUNCHER_ENV_LOWER = new Set([...LAUNCHER_ENV].map((name) => name.toLowerCase()))

export class McpCommandNotFoundError extends Error {
  constructor(readonly command: string) {
    super(`${command} isn’t installed on this computer.`)
    this.name = 'McpCommandNotFoundError'
  }
}

function readEnvValue(
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform
): string | undefined {
  if (platform !== 'win32') {
    return env[name]
  }
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) {
      return value
    }
  }
  return undefined
}

function resolveWindowsExtensionlessPath(path: string): string {
  if (isSpawnableCommand('win32', path)) {
    return path
  }
  for (const ext of ['.cmd', '.exe', '.bat']) {
    const candidate = `${path}${ext}`
    try {
      if (statSync(candidate).isFile()) {
        return candidate
      }
    } catch {
      // Try next extension.
    }
  }
  return path
}

export function prepareMcpCommandLaunch(
  server: McpCommandLaunchInput,
  cwd: string,
  options: {
    platform?: NodeJS.Platform
    baseEnv?: NodeJS.ProcessEnv
    homeDir?: string
  } = {}
): { program: string; args: string[]; env: NodeJS.ProcessEnv } {
  const platform = options.platform ?? process.platform
  const baseEnv = options.baseEnv ?? process.env
  const homeDir = options.homeDir ?? homedir()
  const cleaned: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    const isLauncher =
      platform === 'win32' ? LAUNCHER_ENV_LOWER.has(key.toLowerCase()) : LAUNCHER_ENV.has(key)
    if (!isLauncher) {
      cleaned[key] = value
    }
  }
  const restored: Record<string, string> = {}
  const nodeOptions = readEnvValue(baseEnv, 'ORCA_NODE_OPTIONS', platform)
  if (nodeOptions) {
    restored.NODE_OPTIONS = nodeOptions
  }
  const nodeRepl = readEnvValue(baseEnv, 'ORCA_NODE_REPL_EXTERNAL_MODULE', platform)
  if (nodeRepl) {
    restored.NODE_REPL_EXTERNAL_MODULE = nodeRepl
  }
  const withRestored =
    Object.keys(restored).length > 0
      ? overlayEnvironmentVariables(cleaned, restored, platform)
      : cleaned
  const env = overlayEnvironmentVariables(withRestored, server.env, platform)
  const expanded =
    server.command.startsWith('~/') || (platform === 'win32' && server.command.startsWith('~\\'))
      ? join(homeDir, server.command.slice(2))
      : server.command
  if (/[\\/]/.test(expanded)) {
    const resolved = isAbsolute(expanded) ? expanded : resolve(cwd, expanded)
    const program = platform === 'win32' ? resolveWindowsExtensionlessPath(resolved) : resolved
    return {
      program,
      args: server.args,
      env: withCliRuntimeOnPath(program, env, { platform })
    }
  }
  const rawPath = readEnvValue(env, 'PATH', platform)
  const found = resolveCliCommand(expanded, {
    pathEnv: rawPath !== undefined ? (pathEnvRelativeTo(rawPath, cwd, platform) ?? null) : null,
    platform,
    homePath: homeDir
  })
  if (!isAbsolute(found)) {
    throw new McpCommandNotFoundError(server.command)
  }
  return {
    program: found,
    args: server.args,
    env: withCliRuntimeOnPath(found, env, { platform })
  }
}

/** The command takes the agent's stdio directly, or through the Gemini schema proxy for Antigravity. */
export async function runMcpCommandBridge(
  connection: McpCommandLaunchInput,
  cwd: string,
  options: { normalizeToolSchemas?: boolean } = {}
): Promise<number> {
  let launch: ReturnType<typeof prepareMcpCommandLaunch>
  try {
    launch = prepareMcpCommandLaunch(connection, cwd)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`orca mcp connect: couldn't start ${connection.command}: ${message}\n`)
    return 1
  }
  const normalize = options.normalizeToolSchemas === true
  const child = spawnProcess({
    program: launch.program,
    args: launch.args,
    cwd,
    env: launch.env,
    stdio: normalize ? ['pipe', 'pipe', 'inherit'] : 'inherit'
  })
  const stopProxy =
    normalize && child.stdin && child.stdout
      ? pipeNormalizedStdioMcp({
          agentIn: process.stdin,
          agentOut: process.stdout,
          childIn: child.stdin,
          childOut: child.stdout
        })
      : null
  const onSigint = (): void => {
    child.kill('SIGINT')
  }
  const onSigterm = (): void => {
    child.kill('SIGTERM')
  }
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)
  try {
    return await new Promise<number>((resolveExit) => {
      child.once('error', (error) => {
        process.stderr.write(
          `orca mcp connect: couldn't start ${connection.command}: ${error.message}\n`
        )
        resolveExit(1)
      })
      child.once('close', (code) => resolveExit(code ?? 1))
    })
  } finally {
    stopProxy?.()
    process.off('SIGINT', onSigint)
    process.off('SIGTERM', onSigterm)
  }
}
