#!/usr/bin/env node

// The SSH bridge runs here, but ORCA_CLI_CWD carries the remote caller's directory.
function resolveInvocationCwd(): string {
  const override = process.env.ORCA_CLI_CWD
  return typeof override === 'string' && override.length > 0 ? override : process.cwd()
}

async function runLightweightCommand(argv: string[], cwd: string): Promise<boolean> {
  if (argv[0] !== 'mcp') {
    return false
  }
  if (argv[1] === 'stdio-bridge') {
    await import('./runtime/app-launch/packaged-cli-interpreter.js')
    const { runMcpStdioBridge } = await import('./mcp/mcp-stdio-bridge.js')
    await runMcpStdioBridge(argv.slice(2), cwd)
    return true
  }
  if (argv[1] !== 'connect') {
    return false
  }
  const { canServeInertConnect } = await import('./mcp/inert-connect.js')
  if (!canServeInertConnect(argv, process.env)) {
    return false
  }
  const { serveNoTools } = await import('../main/mcp-servers/agent-files/mcp-stdio-server.js')
  const { readOrcaCliVersion } = await import('./cli-version.js')
  await serveNoTools(readOrcaCliVersion() ?? '0.0.0')
  process.exitCode = 0
  return true
}

export async function main(
  argv = process.argv.slice(2),
  cwd = resolveInvocationCwd(),
  configureExecutable?: (commandPath: readonly string[]) => void
): Promise<void> {
  if (await runLightweightCommand(argv, cwd)) {
    return
  }
  const { runCliMain } = await import('./cli-main.js')
  await runCliMain(argv, cwd, configureExecutable)
}

export async function runExecutable(argv: string[]): Promise<void> {
  try {
    const cwd = resolveInvocationCwd()
    if (await runLightweightCommand(argv, cwd)) {
      return
    }
    const { runCliExecutable } = await import('./cli-main.js')
    await runCliExecutable(argv, cwd)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    process.exitCode = 1
    process.stderr.write(`orca: ${reason}\n`)
  }
}

if (require.main === module) {
  void runExecutable(process.argv.slice(2))
}
