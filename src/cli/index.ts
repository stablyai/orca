#!/usr/bin/env node
import './runtime/app-launch/packaged-cli-interpreter'
import { readOrcaCliVersion } from './cli-version'

// The SSH bridge runs here, but ORCA_CLI_CWD carries the remote caller's directory.
function resolveInvocationCwd(): string {
  const override = process.env.ORCA_CLI_CWD
  return typeof override === 'string' && override.length > 0 ? override : process.cwd()
}

function isHeavyCommandInvocation(argv: readonly string[]): boolean {
  return (
    argv[0] === 'work' &&
    (argv[1] === 'wrap' || argv[1] === 'run') &&
    argv.length > 2 &&
    argv[2] !== '--help' &&
    argv[2] !== '-h'
  )
}

function writeVersionIfRequested(argv: readonly string[]): boolean {
  if (argv.length !== 1 || (argv[0] !== '--version' && argv[0] !== '-v')) {
    return false
  }
  const version = readOrcaCliVersion()
  if (!version) {
    process.stderr.write('Could not determine the Orca version for this build.\n')
    process.exitCode = 1
    return true
  }
  process.stdout.write(`${version}\n`)
  return true
}

export async function main(
  argv = process.argv.slice(2),
  cwd = resolveInvocationCwd(),
  configureExecutable?: (commandPath: readonly string[]) => void
): Promise<void> {
  if (writeVersionIfRequested(argv)) {
    return
  }
  if (isHeavyCommandInvocation(argv)) {
    const { runHeavyCommandCli } = await import('./workloads/heavy-command-runner.js')
    await runHeavyCommandCli(argv.slice(2), cwd, argv[1] === 'run')
    return
  }
  if (argv[0] === 'mcp' && argv[1] === 'stdio-bridge') {
    const { runMcpStdioBridge } = await import('./mcp/mcp-stdio-bridge.js')
    await runMcpStdioBridge(argv.slice(2), cwd)
    return
  }
  const { runCliMain } = await import('./cli-main.js')
  await runCliMain(argv, cwd, configureExecutable)
}

if (require.main === module) {
  const argv = process.argv.slice(2)
  if (!writeVersionIfRequested(argv)) {
    const cwd = resolveInvocationCwd()
    if ((argv[0] === 'mcp' && argv[1] === 'stdio-bridge') || isHeavyCommandInvocation(argv)) {
      void main(argv, cwd)
    } else {
      void import('./cli-main.js').then(({ runCliExecutable }) => runCliExecutable(argv, cwd))
    }
  }
}
