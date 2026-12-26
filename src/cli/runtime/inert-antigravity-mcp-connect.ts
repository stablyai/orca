// Antigravity ACP starts every synced `orca mcp connect` entry beside its own direct MCP servers.
// Those inert bridges only need the no-tools MCP responder, so the CLI dispatcher (and the Bun
// launchers that skip the dispatcher) answer them without loading the full command graph.
import { CLI_GLOBAL_FLAGS, CLI_GLOBAL_VALUE_FLAGS } from '../../shared/cli/cli-argument-boundary'
import {
  effectiveAllowedFlags,
  findCommandSpec,
  isBooleanFlag,
  normalizeCommandPositionals,
  parseArgs,
  resolveHelpPath
} from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import { MCP_COMMAND_SPECS } from '../specs/mcp'
import { isInertAntigravityMcpConnect } from './session-tool-caller'

const MCP_COMMAND_PATHS = MCP_COMMAND_SPECS.flatMap((spec) => specPaths(spec))
const GLOBAL_FLAGS = new Set(CLI_GLOBAL_FLAGS)
const GLOBAL_VALUE_FLAGS = new Set(CLI_GLOBAL_VALUE_FLAGS)

/** True only when the full CLI would pass validation and take its inert Antigravity MCP branch. */
export function isInertAntigravityMcpConnectInvocation(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): boolean {
  // Leading flags can name another command in the full CLI, whose command index then differs from
  // the MCP-only parse below. Synced entries start with literal `mcp connect`; let prefixed calls
  // reach the full CLI.
  if (argv[0] !== 'mcp' || argv[1] !== 'connect') {
    return false
  }
  const parsed = normalizeCommandPositionals(
    MCP_COMMAND_SPECS,
    parseArgs([...argv], MCP_COMMAND_PATHS, MCP_COMMAND_SPECS)
  )
  if (resolveHelpPath(parsed) !== null) {
    return false
  }
  if (parsed.positionalFlagConflicts && parsed.positionalFlagConflicts.length > 0) {
    return false
  }
  if (!isInertAntigravityMcpConnect(parsed.commandPath, parsed.flags, env)) {
    return false
  }
  const spec = findCommandSpec(MCP_COMMAND_SPECS, parsed.commandPath)
  if (!spec) {
    return false
  }
  // Validation runs before the inert branch; anything it would reject must take the full path.
  const allowedFlags = new Set(effectiveAllowedFlags(spec))
  for (const [flag, value] of parsed.flags) {
    if (GLOBAL_VALUE_FLAGS.has(flag) && (typeof value !== 'string' || value.length === 0)) {
      return false
    }
    if (!GLOBAL_FLAGS.has(flag) && !allowedFlags.has(flag)) {
      return false
    }
    if (typeof value === 'string' && isBooleanFlag(flag, spec)) {
      return false
    }
  }
  return true
}

/** Answers an inert Antigravity MCP bridge and resolves once its stdio closes. */
export async function serveInertAntigravityMcpConnect(): Promise<void> {
  const [{ serveNoTools }, { readOrcaCliVersion }] = await Promise.all([
    import('../../main/mcp-servers/agent-files/mcp-connect-bridge.js'),
    import('../cli-version.js')
  ])
  await serveNoTools(readOrcaCliVersion() ?? '0.0.0')
  process.exitCode = 0
}
