import type { AutomationPrecheckInvocation } from '../../../shared/automations/launch/automation-precheck'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'

const PRECHECK_ENV_KEYS = {
  automationId: 'ORCA_AUTOMATION_ID',
  runId: 'ORCA_AUTOMATION_RUN_ID',
  scheduledFor: 'ORCA_AUTOMATION_SCHEDULED_FOR'
} as const

const PRECHECK_ENV_KEY_SET: ReadonlySet<string> = new Set(Object.values(PRECHECK_ENV_KEYS))

export function buildAutomationPrecheckEnv(
  base: NodeJS.ProcessEnv,
  invocation: AutomationPrecheckInvocation,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  const caseInsensitive = platform === 'win32'
  for (const [key, value] of Object.entries(base)) {
    if (PRECHECK_ENV_KEY_SET.has(caseInsensitive ? key.toUpperCase() : key)) {
      continue
    }
    env[key] = value
  }
  env[PRECHECK_ENV_KEYS.automationId] = invocation.automationId
  env[PRECHECK_ENV_KEYS.runId] = invocation.runId
  env[PRECHECK_ENV_KEYS.scheduledFor] = String(invocation.scheduledFor)
  return env
}

export function buildSshAutomationPrecheckCommand(
  cwd: string,
  command: string,
  invocation: AutomationPrecheckInvocation
): string {
  const exports = [
    `${PRECHECK_ENV_KEYS.automationId}=${quotePosixShell(invocation.automationId)}`,
    `${PRECHECK_ENV_KEYS.runId}=${quotePosixShell(invocation.runId)}`,
    `${PRECHECK_ENV_KEYS.scheduledFor}=${quotePosixShell(String(invocation.scheduledFor))}`
  ].join(' ')
  // Why: exiting on failed export or cd stops `||`, `;` and later lines from running in $HOME without the bound env.
  return `export ${exports} || exit\ncd -- ${quotePosixShell(cwd)} || exit\n${command}`
}
