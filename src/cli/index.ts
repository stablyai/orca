#!/usr/bin/env node
import './runtime/app-launch/packaged-cli-interpreter'
import { TERMINAL_OPEN_RELAY_COMMAND } from '../shared/terminal/open-relay/terminal-open-document'

// The SSH bridge runs here, but ORCA_CLI_CWD carries the remote caller's directory.
function resolveInvocationCwd(): string {
  const override = process.env.ORCA_CLI_CWD
  return typeof override === 'string' && override.length > 0 ? override : process.cwd()
}

export async function main(
  argv = process.argv.slice(2),
  cwd = resolveInvocationCwd(),
  configureExecutable?: (commandPath: readonly string[]) => void
): Promise<void> {
  if (argv[0] === 'mcp' && argv[1] === 'stdio-bridge') {
    const { runMcpStdioBridge } = await import('./mcp/mcp-stdio-bridge.js')
    await runMcpStdioBridge(argv.slice(2), cwd)
    return
  }
  if (argv[0] === TERMINAL_OPEN_RELAY_COMMAND) {
    const { runTerminalOpenRelay } = await import('./terminals/terminal-open-relay.js')
    await runTerminalOpenRelay(argv.slice(1))
    return
  }
  const { runCliMain } = await import('./cli-main.js')
  await runCliMain(argv, cwd, configureExecutable)
}

if (require.main === module) {
  const argv = process.argv.slice(2)
  const cwd = resolveInvocationCwd()
  if (
    (argv[0] === 'mcp' && argv[1] === 'stdio-bridge') ||
    argv[0] === TERMINAL_OPEN_RELAY_COMMAND
  ) {
    void main(argv, cwd)
  } else {
    void import('./cli-main.js').then(({ runCliExecutable }) => runCliExecutable(argv, cwd))
  }
}
