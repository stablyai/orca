import type { HandlerContext } from '../dispatch/dispatch'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { describeRemoteServerSelection } from '../hosts/remote-server-selection'
import { isLocalEnvironmentSelector, LOCAL_ENVIRONMENT } from '../hosts/local-environment-selector'

const PAIRING_CODE_FLAG = '--pairing-code'
/** Stands in for a pairing code so it renders unquoted and never reaches output an agent may log. */
const SAME_PAIRING_CODE = '<same code>'

/** `orca <args>` with any pairing code replaced by a placeholder. */
function cliCommand(args: readonly string[]): string {
  const words: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === PAIRING_CODE_FLAG) {
      words.push(arg, SAME_PAIRING_CODE)
      index += 1
    } else if (arg.startsWith(`${PAIRING_CODE_FLAG}=`)) {
      words.push(`${PAIRING_CODE_FLAG}=${SAME_PAIRING_CODE}`)
    } else {
      words.push(quoteCliCommandArgument(arg))
    }
  }
  return ['orca', ...words].join(' ')
}

/** The caller's exact command with `--approve <fingerprint>`, so nothing else changes on re-run. */
export function approvalRerunCommand(rawArgs: readonly string[], fingerprint: string): string {
  const kept: string[] = []
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index]
    if (arg === '--approve') {
      index += 1
      continue
    }
    if (arg.startsWith('--approve=')) {
      continue
    }
    kept.push(arg)
  }
  return cliCommand([...kept, '--approve', fingerprint])
}

/** A host-sent recovery command, sent to the same Orca host this invocation reached. */
function hostRecoveryCommand(ctx: HandlerContext, args: readonly string[]): string {
  const command = args.map(quoteCliCommandArgument).join(' ')
  const environment = ctx.flags.get('environment')
  const selector = isLocalEnvironmentSelector(environment)
    ? `--environment ${LOCAL_ENVIRONMENT}`
    : describeRemoteServerSelection(ctx.flags)?.flag
  return `orca ${command}${selector ? ` ${selector}` : ''}`
}

export function recoveryCommandsOf(data: unknown): string[][] {
  const commands =
    typeof data === 'object' && data !== null && 'recoveryCommands' in data
      ? data.recoveryCommands
      : null
  return Array.isArray(commands)
    ? commands.filter(
        (command): command is string[] =>
          Array.isArray(command) && command.every((arg) => typeof arg === 'string')
      )
    : []
}

/** Host recovery steps followed by its commands, each aimed at the host that refused. */
export function hostRecoverySteps(ctx: HandlerContext, data: unknown): string[] {
  return [
    ...nextStepsOf(data),
    ...recoveryCommandsOf(data).map((args) => `Run: ${hostRecoveryCommand(ctx, args)}`)
  ]
}

export function approvalFingerprintOf(data: unknown): string | null {
  return typeof data === 'object' &&
    data !== null &&
    'approvalFingerprint' in data &&
    typeof data.approvalFingerprint === 'string'
    ? data.approvalFingerprint
    : null
}

export function nextStepsOf(data: unknown): string[] {
  return typeof data === 'object' &&
    data !== null &&
    'nextSteps' in data &&
    Array.isArray(data.nextSteps)
    ? data.nextSteps.filter((step): step is string => typeof step === 'string')
    : []
}

/** The entries of a host's error-data list whose `fields` are all strings. */
function stringRecords<Field extends string>(
  list: unknown,
  fields: readonly Field[]
): Record<Field, string>[] {
  return Array.isArray(list)
    ? list.filter(
        (entry): entry is Record<Field, string> =>
          typeof entry === 'object' &&
          entry !== null &&
          fields.every((field) => typeof entry[field] === 'string')
      )
    : []
}

export type PendingApproval = { pluginKey: string; approvalFingerprint: string }

export function pendingApprovalsOf(data: unknown): PendingApproval[] {
  const approvals =
    typeof data === 'object' && data !== null && 'approvals' in data ? data.approvals : null
  return stringRecords(approvals, ['pluginKey', 'approvalFingerprint'])
}

/** `nextSteps` is the plugin's own recovery, sent only with a classified failure's `reason`. */
export type UpdateFailure = {
  pluginKey: string
  code: string
  message: string
  reason?: string
  nextSteps: string[]
  recoveryCommands: string[][]
}

export function failedUpdatesOf(data: unknown): UpdateFailure[] {
  const failed = typeof data === 'object' && data !== null && 'failed' in data ? data.failed : null
  return stringRecords(failed, ['pluginKey', 'code', 'message']).map((failure) => {
    const reason = 'reason' in failure ? failure.reason : undefined
    return {
      pluginKey: failure.pluginKey,
      code: failure.code,
      message: failure.message,
      ...(typeof reason === 'string' ? { reason } : {}),
      nextSteps: nextStepsOf(failure),
      recoveryCommands: recoveryCommandsOf(failure)
    }
  })
}

/** `update --all` re-runs per plugin: the same command with the key in place of --all. */
function perPluginArgs(ctx: HandlerContext, pluginKey: string): string[] {
  return (ctx.rawArgs ?? []).map((arg) => (arg === '--all' ? pluginKey : arg))
}

export function perPluginApprovalCommands(
  ctx: HandlerContext,
  approvals: PendingApproval[]
): string[] {
  return approvals.map(
    (approval) =>
      `To approve ${approval.pluginKey}, run: ${approvalRerunCommand(perPluginArgs(ctx, approval.pluginKey), approval.approvalFingerprint)}`
  )
}

/** A failed plugin's own recovery when the host sent one, else its own update to see how to fix it. */
export function perPluginFailureCommands(ctx: HandlerContext, failed: UpdateFailure[]): string[] {
  return failed.flatMap((failure) => {
    const own = hostRecoverySteps(ctx, failure)
    if (own.length > 0) {
      return own.map((step) => `${failure.pluginKey}: ${step}`)
    }
    return [
      `To retry ${failure.pluginKey} and see how to fix it, run: ${cliCommand(perPluginArgs(ctx, failure.pluginKey))}`
    ]
  })
}
