// The full Orca CLI entry, imported by the lightweight `src/cli/index.ts` dispatcher whenever the
// inert Antigravity MCP bridge fast path does not answer the invocation itself.
import './runtime/app-launch/packaged-cli-interpreter'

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
  const { runCliMain } = await import('./cli-main.js')
  await runCliMain(argv, cwd, configureExecutable)
}

export async function runExecutable(argv: string[], cwd: string): Promise<void> {
  if (argv[0] === 'mcp' && argv[1] === 'stdio-bridge') {
    await main(argv, cwd)
    return
  }
  const { runCliExecutable } = await import('./cli-main.js')
  await runCliExecutable(argv, cwd)
}
