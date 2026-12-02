// What Settings shows next to the OpenShell switch: is the CLI installed, which gateways exist, and
// is the one sandboxes will use connected.
import { homedir } from 'node:os'
import { runProcess } from '@orca/process-host'
import {
  parseOpenShellGatewayList,
  parseOpenShellStatus
} from '../../../shared/remote-runtime/openshell/openshell-cli-output'
import type { OpenShellSetupStatus } from '../../../shared/remote-runtime/openshell/openshell-setup-status'
import { resolveCommandOnLocalPath } from '../../ipc/command-path/command-path-resolver'
import { QUICK_COMMAND_TIMEOUT_MS, openShellEnv } from './openshell-command-runner'

const STATUS_TIMEOUT_MS = 15_000

export async function checkOpenShellSetup(gateway: string): Promise<OpenShellSetupStatus> {
  const env = openShellEnv(gateway.trim())
  const cliPath = await resolveCommandOnLocalPath('openshell', { env, cwd: homedir() })
  if (!cliPath) {
    return { cli: null, gateways: [], gateway: null, error: null }
  }
  const run = (args: string[], timeoutMs = QUICK_COMMAND_TIMEOUT_MS) =>
    runProcess({ program: cliPath, args, env, timeoutMs }).catch((error: unknown) => ({
      code: null,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      timedOut: false
    }))
  const [version, list, status] = await Promise.all([
    run(['--version']),
    run(['gateway', 'list']),
    run(['status'], STATUS_TIMEOUT_MS)
  ])
  const parsed = parseOpenShellStatus(status.stdout)
  return {
    cli: { path: cliPath, version: version.stdout.trim().replace(/^openshell\s+/, '') },
    gateways: parseOpenShellGatewayList(list.stdout),
    gateway: parsed,
    error:
      parsed?.connected === true
        ? null
        : (status.stderr || status.stdout).trim().split('\n').slice(0, 3).join(' ') || null
  }
}
