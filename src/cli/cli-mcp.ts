export async function runMcpCommand(argv: string[], cwd: string): Promise<boolean> {
  if (argv[1] === 'stdio-bridge') {
    await import('./runtime/app-launch/packaged-cli-interpreter.js')
    const { runMcpStdioBridge } = await import('./mcp/mcp-stdio-bridge.js')
    await runMcpStdioBridge(argv.slice(2), cwd)
    return true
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
