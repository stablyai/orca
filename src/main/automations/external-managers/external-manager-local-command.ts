import { runProcess } from '@orca/process-host'
import { OPENCLAW_AUTOMATION_FAILURE_COPY } from '../../../shared/automations/external/external-automation-failure-copy'
import { resolveCommandOnLocalPath } from '../../ipc/command-path/command-path-resolver'
import { getSystem32ExePath } from '../../windows/windows-command-paths'

const LOCAL_COMMAND_LOOKUP_TIMEOUT_MS = 5_000
const LOCAL_AUTOMATION_COMMAND_TIMEOUT_MS = 30_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertLocalOpenClawGateway(content: string): void {
  let local = false
  try {
    const status: unknown = JSON.parse(content)
    const gateway = isRecord(status) ? status.gateway : undefined
    if (isRecord(gateway) && typeof gateway.url === 'string') {
      const url = new URL(gateway.url)
      // A remote configuration can use a loopback SSH tunnel. Require the CLI's local default.
      local =
        gateway.mode === 'local' &&
        gateway.urlSource === 'local loopback' &&
        gateway.misconfigured === false &&
        (url.protocol === 'ws:' || url.protocol === 'wss:') &&
        (url.hostname === '127.0.0.1' || url.hostname === '[::1]')
    }
  } catch {
    // An unknown status format cannot establish ownership of the Gateway's jobs.
  }
  if (!local) {
    throw new Error(OPENCLAW_AUTOMATION_FAILURE_COPY.localGatewayRequired)
  }
}

function runLocalProviderCommand(
  command: string,
  args: string[],
  options: { timeoutMs: number; timeoutMessage: string }
): Promise<string> {
  return runProcess({ program: command, args, timeoutMs: options.timeoutMs }).then((result) => {
    if (result.timedOut) {
      throw new Error(options.timeoutMessage)
    }
    if (result.code !== 0) {
      throw new Error(
        result.stderr.trim() || `Command exited with code ${result.code ?? 'unknown'}.`
      )
    }
    return result.stdout
  })
}

export async function isExternalAutomationCommandOnPath(command: string): Promise<boolean> {
  const finder = process.platform === 'win32' ? getSystem32ExePath('where.exe') : 'which'
  try {
    await runLocalProviderCommand(finder, [command], {
      timeoutMs: LOCAL_COMMAND_LOOKUP_TIMEOUT_MS,
      timeoutMessage: `Command lookup timed out after ${LOCAL_COMMAND_LOOKUP_TIMEOUT_MS}ms.`
    })
    return true
  } catch {
    return false
  }
}

export async function runLocalAutomationCommand(command: string, args: string[]): Promise<string> {
  // Windows npm shims are .cmd files that a bare name cannot spawn.
  const program =
    process.platform === 'win32' ? ((await resolveCommandOnLocalPath(command)) ?? command) : command
  const options = {
    timeoutMs: LOCAL_AUTOMATION_COMMAND_TIMEOUT_MS,
    timeoutMessage: `Local automation command timed out after ${LOCAL_AUTOMATION_COMMAND_TIMEOUT_MS}ms.`
  }
  if (command === 'openclaw') {
    assertLocalOpenClawGateway(
      await runLocalProviderCommand(program, ['status', '--json'], options)
    )
  }
  return runLocalProviderCommand(program, args, options)
}
