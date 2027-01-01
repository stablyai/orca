import { runProcess } from '@orca/process-host'
import { resolveCommandOnLocalPath } from '../../command-path/command-path-resolver'
import { isPlainRecord } from '#shared/validation/plain-record'
import { describeExternalManagerFailure } from './external-automation-manager-cache'

const LOCAL_AUTOMATION_COMMAND_TIMEOUT_MS = 30_000

type CommandStopOptions = { signal?: AbortSignal; terminationBarrier?: boolean }

function runLocalProviderCommand(
  command: string,
  args: string[],
  {
    timeoutMessage,
    ...processOptions
  }: CommandStopOptions & { timeoutMs: number; timeoutMessage: string }
): Promise<string> {
  return runProcess({ program: command, args, ...processOptions }).then((result) => {
    if (result.timedOut) {
      throw new Error(timeoutMessage)
    }
    if (result.code !== 0) {
      throw new Error(
        result.stderr.trim() || `Command exited with code ${result.code ?? 'unknown'}.`
      )
    }
    return result.stdout
  })
}

export async function runLocalAutomationCommand(
  command: string,
  args: string[],
  stopOptions?: CommandStopOptions
): Promise<string> {
  // Windows npm shims are .cmd files that a bare name cannot spawn.
  const program =
    process.platform === 'win32' ? ((await resolveCommandOnLocalPath(command)) ?? command) : command
  return runLocalProviderCommand(program, args, {
    ...stopOptions,
    timeoutMs: LOCAL_AUTOMATION_COMMAND_TIMEOUT_MS,
    timeoutMessage: `Local automation command timed out after ${LOCAL_AUTOMATION_COMMAND_TIMEOUT_MS}ms.`
  })
}

export async function readLocalAutomationJson(
  command: string,
  args: string[],
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  // OpenClaw can respawn itself, so killing only the root would leave the real CLI running.
  const stdout = await runLocalAutomationCommand(command, args, {
    signal,
    terminationBarrier: true
  })
  let parsed: unknown = null
  try {
    parsed = JSON.parse(stdout)
  } catch {}
  if (!isPlainRecord(parsed)) {
    throw new Error(describeExternalManagerFailure(null))
  }
  return parsed
}
