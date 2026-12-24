#!/usr/bin/env node
// Lightweight CLI entry. Inert Antigravity MCP bridges are answered here so they never load the
// full CLI; every other invocation loads it from the sibling `cli-entry.js`.
import './runtime/app-launch/packaged-cli-interpreter'
import type * as CliEntryModule from './cli-entry.js'
import {
  isInertAntigravityMcpConnectInvocation,
  serveInertAntigravityMcpConnect
} from './runtime/inert-antigravity-mcp-connect'

// The SSH bridge runs here, but ORCA_CLI_CWD carries the remote caller's directory.
function resolveInvocationCwd(): string {
  const override = process.env.ORCA_CLI_CWD
  return typeof override === 'string' && override.length > 0 ? override : process.cwd()
}

// `require` avoids Node's ESM loader on the built CommonJS entry; test runs load the TypeScript source.
async function loadCliEntry(): Promise<typeof CliEntryModule> {
  if (typeof require === 'function' && __filename.endsWith('.js')) {
    const entry: typeof CliEntryModule = require('./cli-entry.js')
    return entry
  }
  return import('./cli-entry.js')
}

export async function main(
  argv = process.argv.slice(2),
  cwd = resolveInvocationCwd(),
  configureExecutable?: (commandPath: readonly string[]) => void
): Promise<void> {
  if (isInertAntigravityMcpConnectInvocation(argv, process.env)) {
    await serveInertAntigravityMcpConnect()
    return
  }
  const { main: runCliEntry } = await loadCliEntry()
  await runCliEntry(argv, cwd, configureExecutable)
}

if (require.main === module) {
  const argv = process.argv.slice(2)
  const cwd = resolveInvocationCwd()
  if (isInertAntigravityMcpConnectInvocation(argv, process.env)) {
    void serveInertAntigravityMcpConnect()
  } else {
    void loadCliEntry().then(({ runExecutable }) => runExecutable(argv, cwd))
  }
}
