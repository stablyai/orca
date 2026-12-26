import { runProcess } from '@orca/process-host'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { tokenizeCommandLine } from '../../shared/agent-status/process/agent-command-line-entrypoint'
import { errorMessage } from '../../shared/errors/error-message'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'
import { EmulatorError } from './emulator-errors'

// Longer than simctl's: a wrapper may reconfigure the simulator before booting it.
const BOOT_COMMAND_TIMEOUT_MS = 150_000
const MAX_OUTPUT_BYTES = 1024 * 1024
const DETAIL_LINES = 5

let configuredCommand = ''

export function setConfiguredSimulatorBootCommand(command: string | null | undefined): void {
  configuredCommand = command?.trim() ?? ''
}

export function hasSimulatorBootCommand(): boolean {
  return configuredCommand !== ''
}

/** `message` is fit for any caller; `output` is what the user's script or path revealed. */
export class SimulatorBootCommandError extends EmulatorError {
  constructor(
    reason: string,
    private readonly output = ''
  ) {
    super(
      'emulator_helper_failed',
      emulatorFailureText('simulatorBootCommandFailed', { detail: reason })
    )
  }

  withOutput(): EmulatorError {
    return this.output ? new SimulatorBootCommandError(this.output) : this
  }
}

/** Runs the user's boot command with the UDID as its own last argument; no shell reads either. */
export async function runSimulatorBootCommand(udid: string): Promise<void> {
  const [program, ...args] = parseBootCommand(configuredCommand)
  let result
  try {
    result = await runProcess({
      program,
      args: [...args, udid],
      maxOutputBytes: MAX_OUTPUT_BYTES,
      timeoutMs: BOOT_COMMAND_TIMEOUT_MS,
      settleOnExit: true,
      terminationBarrier: true
    })
  } catch (error) {
    throw new SimulatorBootCommandError('it could not be started', errorMessage(error))
  }
  if (result.timedOut) {
    throw new SimulatorBootCommandError(`timed out after ${BOOT_COMMAND_TIMEOUT_MS / 1000} s`)
  }
  if (result.code !== 0) {
    throw new SimulatorBootCommandError(
      result.signal ? `signal ${result.signal}` : `exit code ${result.code}`,
      lastLines(result.stderr) || lastLines(result.stdout)
    )
  }
}

function parseBootCommand(command: string): string[] {
  // The tokenizer accepts an open quote, which would swallow this extra last word.
  const argv = tokenizeCommandLine(`${command} end`)
  if (argv.pop() !== 'end') {
    throw new SimulatorBootCommandError('it has an unclosed quote or ends with a backslash')
  }
  const expanded = argv.map(expandHome)
  if (!isAbsolute(expanded[0] ?? '')) {
    throw new SimulatorBootCommandError(
      'it must start with a full path, such as /Users/you/boot.sh or ~/boot.sh'
    )
  }
  return expanded
}

// No shell runs, so `~/` must be expanded here.
function expandHome(token: string): string {
  return token.startsWith('~/') ? join(homedir(), token.slice(2)) : token
}

function lastLines(output: string): string {
  return output.trim().split(/\r?\n/).slice(-DETAIL_LINES).join('\n')
}
