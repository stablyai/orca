#!/usr/bin/env node
import { errorMessage } from '#shared/errors/error-message'

// The SSH bridge runs here, but ORCA_CLI_CWD carries the remote caller's directory.
function resolveInvocationCwd(): string {
  const override = process.env.ORCA_CLI_CWD
  return typeof override === 'string' && override.length > 0 ? override : process.cwd()
}

async function runLightweightCommand(argv: string[], cwd: string): Promise<boolean> {
  if (argv[0] !== 'mcp' || (argv[1] !== 'connect' && argv[1] !== 'stdio-bridge')) {
    return false
  }
  const { runMcpCommand } = await import('./cli-mcp.js')
  return runMcpCommand(argv, cwd)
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
    const reason = errorMessage(error)
    process.exitCode = 1
    process.stderr.write(`orca: ${reason}\n`)
  }
}

if (require.main === module) {
  void runExecutable(process.argv.slice(2))
}
