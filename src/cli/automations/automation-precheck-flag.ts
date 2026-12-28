import type { AutomationPrecheck } from '../../shared/automations/automation-definition'
import {
  DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS,
  MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS
} from '../../shared/automations/launch/automation-precheck'
import { getOptionalPositiveIntegerFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

type CommandCheckFlags = {
  command: string | null | undefined
  timeoutSeconds: number | undefined
}

type CommandCheckFlagNames = {
  command: string
  timeout: string
  label: string
}

const PRECHECK_FLAGS: CommandCheckFlagNames = {
  command: 'precheck',
  timeout: 'precheck-timeout',
  label: '--precheck'
}

const ARTIFACT_CHECK_FLAGS: CommandCheckFlagNames = {
  command: 'artifact-check',
  timeout: 'artifact-check-timeout',
  label: '--artifact-check'
}

function readCommandCheckFlags(
  flags: Map<string, string | boolean>,
  names: CommandCheckFlagNames
): CommandCheckFlags {
  const timeoutSeconds = getOptionalPositiveIntegerFlag(flags, names.timeout)
  // An explicit empty value is not "omitted": create would default to 60s and edit would keep the saved timeout.
  if (flags.has(names.timeout) && timeoutSeconds === undefined) {
    throw new RuntimeClientError('invalid_argument', `Invalid numeric value for --${names.timeout}`)
  }
  if (timeoutSeconds !== undefined && timeoutSeconds > MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${names.timeout} must be at most ${MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS} seconds`
    )
  }
  if (!flags.has(names.command)) {
    return { command: undefined, timeoutSeconds }
  }
  const value = flags.get(names.command)
  if (typeof value !== 'string') {
    throw new RuntimeClientError('invalid_argument', `${names.label} requires a command`)
  }
  return { command: value.trim() || null, timeoutSeconds }
}

/** A flag that was not passed keeps the saved value, so editing the command alone does not
 *  drop a timeout the automation was created with. */
function resolveCommandCheck(
  { command, timeoutSeconds }: CommandCheckFlags,
  saved: AutomationPrecheck | null,
  names: CommandCheckFlagNames
): AutomationPrecheck | null | undefined {
  if (command === undefined) {
    if (timeoutSeconds === undefined) {
      return undefined
    }
    if (!saved) {
      throw new RuntimeClientError('invalid_argument', `--${names.timeout} requires ${names.label}`)
    }
    return { command: saved.command, timeoutSeconds }
  }
  if (!command) {
    return null
  }
  return {
    command,
    timeoutSeconds:
      timeoutSeconds ?? saved?.timeoutSeconds ?? DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS
  }
}

export function readPrecheckFlags(flags: Map<string, string | boolean>): CommandCheckFlags {
  return readCommandCheckFlags(flags, PRECHECK_FLAGS)
}

export function readArtifactCheckFlags(flags: Map<string, string | boolean>): CommandCheckFlags {
  return readCommandCheckFlags(flags, ARTIFACT_CHECK_FLAGS)
}

export function resolvePrecheck(
  flags: CommandCheckFlags,
  savedPrecheck: AutomationPrecheck | null
): AutomationPrecheck | null | undefined {
  return resolveCommandCheck(flags, savedPrecheck, PRECHECK_FLAGS)
}

export function resolveArtifactCheck(
  flags: CommandCheckFlags,
  savedCheck: AutomationPrecheck | null
): AutomationPrecheck | null | undefined {
  return resolveCommandCheck(flags, savedCheck, ARTIFACT_CHECK_FLAGS)
}

export function getPrecheckFlag(
  flags: Map<string, string | boolean>
): AutomationPrecheck | null | undefined {
  return resolvePrecheck(readPrecheckFlags(flags), null)
}

export function getArtifactCheckFlag(
  flags: Map<string, string | boolean>
): AutomationPrecheck | null | undefined {
  return resolveArtifactCheck(readArtifactCheckFlags(flags), null)
}
