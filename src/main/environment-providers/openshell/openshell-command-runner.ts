import path from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  ephemeralVmFailure,
  type EphemeralVmFailure
} from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { resolveCommandOnLocalPath } from '../../command-path/command-path-resolver'
import { errorMessage } from '#shared/errors/error-message'
import { parseOpenShellStatus } from '#shared/remote-runtime/openshell/openshell-cli-output'

export const SANDBOX_CREATE_TIMEOUT_MS = 10 * 60_000
export const TRANSFER_TIMEOUT_MS = 10 * 60_000
export const QUICK_COMMAND_TIMEOUT_MS = 60_000

/** Failure that already carries the user-facing message; the step log keeps the details. */
export class OpenShellStepError extends Error {
  constructor(
    readonly failure: EphemeralVmFailure,
    readonly exitCode: number | null = null
  ) {
    super(failure.error)
  }
}

export type StepLog = {
  line: (text: string) => void
  text: () => string
}

export function createStepLog(onStderr?: (chunk: string) => void): StepLog {
  const lines: string[] = []
  return {
    line: (text) => {
      lines.push(text)
      onStderr?.(`${text}\n`)
    },
    text: () => lines.join('\n')
  }
}

export type CommandRunner = (
  program: string,
  args: readonly string[],
  options?: { cwd?: string; timeoutMs?: number; quiet?: boolean }
) => Promise<{ code: number | null; stdout: string; stderr: string }>

/** Runs one command, logging its output; cancellation and timeouts throw step errors. */
export function createCommandRunner(
  env: NodeJS.ProcessEnv,
  log: StepLog,
  signal: AbortSignal | undefined
): CommandRunner {
  return async (program, args, options = {}) => {
    const result = await runProcess({
      program,
      args,
      cwd: options.cwd,
      env,
      signal,
      timeoutMs: options.timeoutMs ?? QUICK_COMMAND_TIMEOUT_MS
    })
    if (signal?.aborted) {
      throw new OpenShellStepError(ephemeralVmFailure('provisionCancelled'))
    }
    if (result.timedOut) {
      throw new OpenShellStepError(
        { error: `${path.basename(program)} ${args[0] ?? ''} timed out.` },
        result.code
      )
    }
    if (!options.quiet) {
      const output = `${result.stdout}${result.stderr}`.trim()
      if (output) {
        log.line(output)
      }
    }
    return result
  }
}

/** The CLI reads OPENSHELL_GATEWAY itself; empty keeps the active gateway. */
export function openShellEnv(gateway: string): NodeJS.ProcessEnv {
  return gateway ? { ...process.env, OPENSHELL_GATEWAY: gateway } : { ...process.env }
}

export async function resolveOpenShell(env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  const openshell = await resolveCommandOnLocalPath('openshell', { env, cwd })
  if (!openshell) {
    throw new OpenShellStepError({
      error: 'The openshell CLI was not found on PATH. Install OpenShell, then try again.'
    })
  }
  return openshell
}

/** The active gateway's name; fails early with a clear message when it is not connected. */
export async function readConnectedGateway(run: CommandRunner, openshell: string): Promise<string> {
  const result = await run(openshell, ['status'], { quiet: true })
  const status = parseOpenShellStatus(result.stdout)
  if (!status || !status.connected) {
    const detail = (result.stderr || result.stdout).trim().split('\n')[0] ?? ''
    throw new OpenShellStepError({
      error: `The OpenShell gateway is not connected${detail ? ` (${detail})` : ''}. Run \`openshell status\`.`
    })
  }
  return status.gateway
}

export function toStepFailure(error: unknown, signal?: AbortSignal): EphemeralVmFailure {
  if (signal?.aborted) {
    return ephemeralVmFailure('provisionCancelled')
  }
  if (error instanceof OpenShellStepError) {
    return error.failure
  }
  return { error: errorMessage(error) }
}
