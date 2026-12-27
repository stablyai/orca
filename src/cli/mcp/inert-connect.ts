import {
  normalizeCommandPositionals,
  parseArgs,
  resolveHelpPath,
  validateCommandAndFlags
} from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import { isInertAntigravityMcpConnect } from '../runtime/session-tool-caller'
import { MCP_COMMAND_SPECS as specs } from '../specs/mcp'

export function canServeInertConnect(argv: string[], env: NodeJS.ProcessEnv): boolean {
  try {
    const raw = parseArgs(argv, specs.flatMap(specPaths), specs)
    // Let the full CLI diagnose ambiguous, repeated or discarded switches.
    if (
      argv.includes('-h') ||
      argv.includes('--') ||
      argv.filter((arg) => arg.startsWith('--')).length !== raw.flags.size
    ) {
      return false
    }
    const parsed = normalizeCommandPositionals(specs, raw)
    if (resolveHelpPath(parsed) || parsed.flags.size !== 2) {
      return false
    }
    validateCommandAndFlags(specs, parsed)
    return isInertAntigravityMcpConnect(parsed.commandPath, parsed.flags, env)
  } catch {
    return false
  }
}
