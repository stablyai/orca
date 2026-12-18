// Prepares a command MCP server's executable path and environment for `topo mcp connect` and
// `topo mcp exec`: strips Topo/Electron launcher vars, restores moved Node options, overlays
// server env case-insensitively on Windows, resolves shims, and pairs sibling Node on PATH.
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { spawnProcess } from '@topo/process-host'
import {
  isSpawnableCommand,
  pathEnvRelativeTo,
  resolveCliCommand,
  withCliRuntimeOnPath
} from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { TOPO_STRUCTURED_SESSION_ENV } from '../../shared/agent-launch/environment/structured-session-marker'
import { overlayEnvironmentVariables } from '../../shared/shell/launch/environment-overlay'

export type McpCommandLaunchInput = {
  command: string
  args: string[]
  env: Record<string, string>
}

// What Topo's launchers set or move aside to run this CLI under Electron; the server gets the
// environment the agent started it with instead.
const LAUNCHER_ENV = new Set([
  'TOPO_USER_DATA_PATH',
  'ELECTRON_RUN_AS_NODE',
  'BUN_BE_BUN',
  'TOPO_APP_EXECUTABLE',
  'TOPO_APP_EXECUTABLE_NEEDS_APP_ROOT',
  'TOPO_NODE_OPTIONS',
  'TOPO_NODE_REPL_EXTERNAL_MODULE',
  'TOPO_CLI_HANDOFF',
  'TOPO_CLI_ELECTRON_EXECUTABLE',
  'TOPO_CLI_APP_ROOT',
  'TOPO_APP_RESOURCES_PATH',
  'TOPO_WINDOWS_PACKAGED_CLI_LAUNCHER',
  'TOPO_MCP_STDIO_TARGET'
])
const LAUNCHER_ENV_LOWER = new Set([...LAUNCHER_ENV].map((name) => name.toLowerCase()))
const STDIO_TARGET_CHUNK_PREFIX = 'TOPO_MCP_STDIO_TARGET_'
const STDIO_TARGET_CHUNK_PREFIX_LOWER = STDIO_TARGET_CHUNK_PREFIX.toLowerCase()
/** Bound stdout drain wait after child exit so descendants inheriting stdout cannot hold the wrapper. */
const STDOUT_FLUSH_GRACE_MS = 250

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
    /** Keep the sealed session's `TOPO_USER_DATA_PATH` when running inside a structured session. */
    preserveUserDataPath?: boolean
  } = {}
): { program: string; args: string[]; env: NodeJS.ProcessEnv } {
  const platform = options.platform ?? process.platform
  const baseEnv = options.baseEnv ?? process.env
  const homeDir = options.homeDir ?? homedir()
  const keepUserDataPath =
    options.preserveUserDataPath === true &&
    (readEnvValue(baseEnv, TOPO_STRUCTURED_SESSION_ENV, platform)?.length ?? 0) > 0
  const cleaned: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    const normalized = platform === 'win32' ? key.toLowerCase() : key
    const isUserDataPath =
      platform === 'win32' ? normalized === 'topo_user_data_path' : key === 'TOPO_USER_DATA_PATH'
    const isLauncher =
      platform === 'win32'
        ? LAUNCHER_ENV_LOWER.has(normalized) ||
          normalized.startsWith(STDIO_TARGET_CHUNK_PREFIX_LOWER)
        : LAUNCHER_ENV.has(key) || key.startsWith(STDIO_TARGET_CHUNK_PREFIX)
    if (!isLauncher || (keepUserDataPath && isUserDataPath)) {
      cleaned[key] = value
    }
  }
  const restored: Record<string, string> = {}
  const nodeOptions = readEnvValue(baseEnv, 'TOPO_NODE_OPTIONS', platform)
  if (nodeOptions) {
    restored.NODE_OPTIONS = nodeOptions
  }
  const nodeRepl = readEnvValue(baseEnv, 'TOPO_NODE_REPL_EXTERNAL_MODULE', platform)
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

/** Runs a command MCP server; when `normalizeForAntigravity` is set, pipes stdio to normalize `tools/list`. */
export async function runMcpCommandBridge(
  connection: McpCommandLaunchInput,
  cwd: string,
  options: { normalizeForAntigravity?: boolean; preserveUserDataPath?: boolean } = {}
): Promise<number> {
  let launch: ReturnType<typeof prepareMcpCommandLaunch>
  try {
    launch = prepareMcpCommandLaunch(connection, cwd, {
      preserveUserDataPath: options.preserveUserDataPath
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`topo mcp connect: couldn't start ${connection.command}: ${message}\n`)
    return 1
  }
  const normalize = options.normalizeForAntigravity === true
  const attachBridge = normalize
    ? (await import('./mcp-stdio-antigravity-bridge.js')).attachStdioAntigravityBridge
    : null
  const child = spawnProcess({
    program: launch.program,
    args: launch.args,
    cwd,
    env: launch.env,
    stdio: normalize ? ['pipe', 'pipe', 'inherit'] : 'inherit'
  })
  const detachBridge =
    attachBridge && child.stdin && child.stdout
      ? attachBridge({
          clientIn: process.stdin,
          clientOut: process.stdout,
          childIn: child.stdin,
          childOut: child.stdout,
          onBrokenSink: () => {
            child.stdout?.destroy()
            child.stdin?.destroy()
            child.kill('SIGTERM')
          }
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
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<number>((resolveExit) => {
      let settled = false
      const settle = (code: number): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(flushTimer)
        resolveExit(code)
      }
      child.once('error', (error) => {
        process.stderr.write(
          `topo mcp connect: couldn't start ${connection.command}: ${error.message}\n`
        )
        settle(1)
      })
      if (!normalize) {
        child.once('exit', (code) => settle(code ?? 1))
        return
      }
      // Flush trailing piped stdout on normal close, bounded so descendants inheriting stdout cannot hang.
      let exitCode: number | null = null
      child.once('close', (code) => settle(code ?? exitCode ?? 1))
      child.once('exit', (code) => {
        exitCode = code ?? 1
        flushTimer = setTimeout(() => settle(exitCode ?? 1), STDOUT_FLUSH_GRACE_MS)
        flushTimer.unref?.()
      })
    })
  } finally {
    clearTimeout(flushTimer)
    detachBridge?.()
    if (normalize) {
      child.stdout?.destroy()
      child.stdin?.destroy()
      // Unref paused stdin so the wrapper exits promptly if the child exits while parent keeps stdin open.
      process.stdin.pause()
      process.stdin.unref?.()
    }
    process.off('SIGINT', onSigint)
    process.off('SIGTERM', onSigterm)
  }
}
