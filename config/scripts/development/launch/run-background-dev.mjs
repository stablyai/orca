#!/usr/bin/env node
// `pnpm dev` with the window kept off screen, for agents that verify over CDP.
import { spawn } from 'node:child_process'
import { resolvePnpmCliInvocation } from '../../tool-invocation/pnpm-cli-invocation.mjs'

const USAGE = `Usage: pnpm dev:background [--dry-run] [-- <pnpm dev args>]

  Runs pnpm dev with ORCA_BACKGROUND_LAUNCH=1: the window stays hidden and never takes focus.
  The CDP URL is the cdpUrl field of the ORCA_DEV_INSTANCE line (also out/dev-instance.json).
  REMOTE_DEBUGGING_PORT=<port> pins the CDP port.

  --dry-run   print what would run, then exit without launching`

const argv = process.argv.slice(2)
const separator = argv.indexOf('--')
const ownArgs = separator === -1 ? argv : argv.slice(0, separator)
const devArgs = separator === -1 ? [] : argv.slice(separator + 1)

if (ownArgs.includes('-h') || ownArgs.includes('--help')) {
  console.log(USAGE)
  process.exit(0)
}
const unknown = ownArgs.find((arg) => arg !== '--dry-run')
if (unknown) {
  console.error(`Unknown argument: ${unknown}\n${USAGE}`)
  process.exit(1)
}

const pnpm = resolvePnpmCliInvocation()
const args = [...pnpm.prefixArgs, 'dev', ...devArgs]
if (ownArgs.includes('--dry-run')) {
  console.log(`ORCA_BACKGROUND_LAUNCH=1 ${[pnpm.command, ...args].join(' ')}`)
  process.exit(0)
}

const child = spawn(pnpm.command, args, {
  env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
  shell: pnpm.shell,
  stdio: 'inherit'
})
// Ctrl+C reaches pnpm through the shared terminal; wait for it to exit.
process.on('SIGINT', () => {})
process.on('SIGTERM', () => child.kill('SIGTERM'))
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
child.on('error', (error) => {
  console.error(`[dev-background] ${error.message}`)
  process.exit(1)
})
