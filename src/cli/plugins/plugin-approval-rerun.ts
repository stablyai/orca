import type { HandlerContext } from '../dispatch/dispatch'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { CLI_BOOLEAN_FLAGS, findCliCommandIndex } from '#shared/cli/cli-argument-boundary'

/** A `plugin …` command's args without `names`, by parseArgs' value rule; the command is never a value. */
export function withoutPluginFlags(
  rawArgs: readonly string[],
  names: ReadonlySet<string>
): string[] {
  const commandIndex = findCliCommandIndex(rawArgs, [['plugin']])
  const kept: string[] = []
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index]
    if (arg === '--') {
      kept.push(...rawArgs.slice(index))
      break
    }
    const name = arg.startsWith('--') ? arg.slice(2).split('=')[0] : null
    if (name === null || !names.has(name)) {
      kept.push(arg)
      continue
    }
    const next = rawArgs[index + 1]
    if (
      !arg.includes('=') &&
      !CLI_BOOLEAN_FLAGS.has(name) &&
      next !== undefined &&
      !next.startsWith('--') &&
      index + 1 !== commandIndex
    ) {
      index += 1
    }
  }
  return kept
}

const APPROVAL_FLAGS = new Set(['approve'])

const withoutApprovalArgs = (rawArgs: readonly string[]): string[] =>
  withoutPluginFlags(rawArgs, APPROVAL_FLAGS)

function formatApprovalRerunCommand(args: readonly string[], fingerprint: string): string {
  const delimiter = args.indexOf('--')
  const optionEnd = delimiter === -1 ? args.length : delimiter
  return ['orca', ...args.slice(0, optionEnd), '--approve', fingerprint, ...args.slice(optionEnd)]
    .map(quoteCliCommandArgument)
    .join(' ')
}

/** The caller's exact command with `--approve <fingerprint>`, so nothing else changes on re-run. */
export function approvalRerunCommand(rawArgs: readonly string[], fingerprint: string): string {
  return formatApprovalRerunCommand(withoutApprovalArgs(rawArgs), fingerprint)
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

export type UpdateFailure = { pluginKey: string; code: string; message: string }

export function failedUpdatesOf(data: unknown): UpdateFailure[] {
  const failed = typeof data === 'object' && data !== null && 'failed' in data ? data.failed : null
  return stringRecords(failed, ['pluginKey', 'code', 'message'])
}

/** `update --all` re-runs per plugin: the same command with the key in place of --all. */
function perPluginArgs(rawArgs: readonly string[], pluginKey: string): string[] {
  return rawArgs.map((arg) => (arg === '--all' ? pluginKey : arg))
}

export function perPluginApprovalCommands(
  ctx: HandlerContext,
  approvals: PendingApproval[]
): string[] {
  const args = withoutApprovalArgs(ctx.rawArgs ?? [])
  return approvals.map(
    (approval) =>
      `To approve ${approval.pluginKey}, run: ${formatApprovalRerunCommand(perPluginArgs(args, approval.pluginKey), approval.approvalFingerprint)}`
  )
}

/** A failed plugin's own update reports its error with the steps to fix it; --all never approves. */
export function perPluginFailureCommands(ctx: HandlerContext, failed: UpdateFailure[]): string[] {
  const args = withoutApprovalArgs(ctx.rawArgs ?? [])
  return failed.map((failure) => {
    const command = ['orca', ...perPluginArgs(args, failure.pluginKey)]
    return `To retry ${failure.pluginKey} and see how to fix it, run: ${command.map(quoteCliCommandArgument).join(' ')}`
  })
}
