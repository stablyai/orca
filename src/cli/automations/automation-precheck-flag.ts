import type {
  AutomationPrecheck,
  AutomationPrecheckOnError
} from '#shared/automations/automation-definition'
import {
  DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS,
  MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS
} from '#shared/automations/launch/automation-precheck'
import { getOptionalPositiveIntegerFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

type PrecheckFlags = {
  command: string | null | undefined
  timeoutSeconds: number | undefined
  onError: AutomationPrecheckOnError | undefined
}

export function readPrecheckFlags(flags: Map<string, string | boolean>): PrecheckFlags {
  const timeoutSeconds = getOptionalPositiveIntegerFlag(flags, 'precheck-timeout')
  // An explicit empty value is not "omitted": create would default to 60s and edit would keep the saved timeout.
  if (flags.has('precheck-timeout') && timeoutSeconds === undefined) {
    throw new RuntimeClientError('invalid_argument', 'Invalid numeric value for --precheck-timeout')
  }
  if (timeoutSeconds !== undefined && timeoutSeconds > MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--precheck-timeout must be at most ${MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS} seconds`
    )
  }
  const rawOnError = flags.get('precheck-on-error')
  if (flags.has('precheck-on-error') && rawOnError !== 'skip' && rawOnError !== 'run') {
    throw new RuntimeClientError('invalid_argument', '--precheck-on-error must be skip or run')
  }
  const onError: AutomationPrecheckOnError | undefined =
    rawOnError === 'skip' || rawOnError === 'run' ? rawOnError : undefined
  if (!flags.has('precheck')) {
    return { command: undefined, timeoutSeconds, onError }
  }
  const value = flags.get('precheck')
  if (typeof value !== 'string') {
    throw new RuntimeClientError('invalid_argument', '--precheck requires a command')
  }
  return { command: value.trim() || null, timeoutSeconds, onError }
}

/** A flag that was not passed keeps the saved value, so editing the command alone does not
 *  drop a timeout or error policy the automation was created with. */
export function resolvePrecheck(
  { command, timeoutSeconds, onError }: PrecheckFlags,
  savedPrecheck: AutomationPrecheck | null | undefined
): AutomationPrecheck | null | undefined {
  if (command === undefined) {
    if (timeoutSeconds === undefined && onError === undefined) {
      return undefined
    }
    if (!savedPrecheck) {
      throw new RuntimeClientError(
        'invalid_argument',
        timeoutSeconds !== undefined
          ? '--precheck-timeout requires --precheck'
          : '--precheck-on-error requires --precheck'
      )
    }
    const nextOnError = onError ?? savedPrecheck.onError
    return {
      command: savedPrecheck.command,
      timeoutSeconds: timeoutSeconds ?? savedPrecheck.timeoutSeconds,
      ...(nextOnError !== undefined ? { onError: nextOnError } : {})
    }
  }
  if (!command) {
    if (onError !== undefined) {
      throw new RuntimeClientError('invalid_argument', '--precheck-on-error requires --precheck')
    }
    return null
  }
  const nextOnError = onError ?? savedPrecheck?.onError
  return {
    command,
    timeoutSeconds:
      timeoutSeconds ??
      savedPrecheck?.timeoutSeconds ??
      DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS,
    ...(nextOnError !== undefined ? { onError: nextOnError } : {})
  }
}

export function getPrecheckFlag(
  flags: Map<string, string | boolean>
): AutomationPrecheck | null | undefined {
  return resolvePrecheck(readPrecheckFlags(flags), null)
}
