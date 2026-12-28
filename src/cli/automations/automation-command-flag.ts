import { getRequiredStringFlag, getOptionalPositiveIntegerFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS,
  MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS
} from '../../shared/automations/launch/automation-precheck'

/** Reuse the host shell, timeout and capture limits of a precheck, but never its skip semantics. */
export function readCommandFlag(flags: Map<string, string | boolean>) {
  if (!flags.has('command')) {
    if (flags.has('command-timeout')) {
      throw new RuntimeClientError('invalid_argument', '--command-timeout requires --command')
    }
    return undefined
  }
  for (const name of [
    'prompt',
    'provider',
    'agent',
    'model',
    'effort',
    'precheck',
    'precheck-timeout',
    'setup',
    'reuse-session',
    'fresh-session',
    'extra-agent-args',
    'runs-in',
    'results-to',
    'on',
    'once',
    'by',
    'base-branch',
    'workspace-mode'
  ]) {
    if (flags.has(name)) {
      throw new RuntimeClientError('invalid_argument', `--command cannot be used with --${name}`)
    }
  }
  const command = getRequiredStringFlag(flags, 'command').trim()
  if (!command) {
    throw new RuntimeClientError('invalid_argument', '--command needs a non-empty command')
  }
  if (flags.get('command-timeout') === '') {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --command-timeout')
  }
  const timeoutSeconds =
    getOptionalPositiveIntegerFlag(flags, 'command-timeout') ??
    DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS
  if (timeoutSeconds > MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--command-timeout must be at most ${MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS} seconds`
    )
  }
  return { command, timeoutSeconds }
}
