import { runProcess } from '@orca/process-host'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { tokenizeCommandLine } from '../../shared/agent-status/process/agent-command-line-entrypoint'
import { errorMessage } from '../../shared/errors/error-message'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'
import { EmulatorError } from './emulator-errors'

// Longer than simctl's: a wrapper may reconfigure the simulator before booting it.
const BOOT_COMMAND_TIMEOUT_MS = 150_000
const MAX_OUTPUT_BYTES = 1024 * 1024
const DETAIL_LINES = 5

let configuredCommand: readonly string[] | null = null
// Overlapping attaches share one run: a wrapper may refuse, or misbehave on, a second boot.
const bootsInFlight = new Map<string, Promise<void>>()

export function setConfiguredSimulatorBootCommand(command: string | null | undefined): void {
  const argv = tokenizeCommandLine(command?.trim() ?? '')
  configuredCommand = argv.length > 0 ? argv : null
}

export function hasSimulatorBootCommand(): boolean {
  return configuredCommand !== null
}

export function simulatorBootCommandError(detail: string): EmulatorError {
  return new EmulatorError(
    'emulator_helper_failed',
    emulatorFailureText('simulatorBootCommandFailed', { detail })
  )
}

/** Runs the user's boot command with the UDID as its own last argument; no shell reads either. */
export function runSimulatorBootCommand(udid: string): Promise<void> {
  const inFlight = bootsInFlight.get(udid)
  if (inFlight) {
    return inFlight
  }
  const run = execBootCommand(udid).finally(() => bootsInFlight.delete(udid))
  bootsInFlight.set(udid, run)
  return run
}

async function execBootCommand(udid: string): Promise<void> {
  const [program, ...args] = configuredCommand ?? []
  let result
  try {
    result = await runProcess({
      program: expandHome(program),
      args: [...args.map(expandHome), udid],
      maxOutputBytes: MAX_OUTPUT_BYTES,
      timeoutMs: BOOT_COMMAND_TIMEOUT_MS
    })
  } catch (error) {
    throw simulatorBootCommandError(errorMessage(error))
  }
  if (result.timedOut) {
    throw simulatorBootCommandError(`timed out after ${BOOT_COMMAND_TIMEOUT_MS / 1000} s`)
  }
  if (result.code !== 0) {
    const reason = result.signal ? `signal ${result.signal}` : `exit code ${result.code}`
    throw simulatorBootCommandError(lastLines(result.stderr) || lastLines(result.stdout) || reason)
  }
}

// No shell runs, so `~/` must be expanded here.
function expandHome(token: string): string {
  return token.startsWith('~/') ? join(homedir(), token.slice(2)) : token
}

function lastLines(output: string): string {
  return output.trim().split(/\r?\n/).slice(-DETAIL_LINES).join('\n')
}
