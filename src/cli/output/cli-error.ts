import type { CliErrorContext } from './cli-error-context'
import { computerUseErrorRecoveryData } from '../../shared/computer/computer-use-error-recovery'
import {
  matchAutomationOwnerConflict,
  stripAutomationOwnerConflictCode
} from '../../shared/automations/ownership/automation-owner-conflict'
import { automationOwnerConflictRecovery } from '../automations/automation-owner-conflict-recovery'
import { worktreeSelectorRecovery } from '../workspaces/worktree-selector-recovery'
import {
  ambiguousWorkspaceChoices,
  selectorAmbiguityRecovery
} from '../workspace-selection/selector-ambiguity-recovery'
import type { RuntimeRpcFailure } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { readableCliErrorMessage } from './cli-error-explanations'
import {
  resolveInvokedCliCommand,
  withInvokedCliCommandInErrorData,
  withInvokedCliCommandInNextStep
} from '../orchestration/recovery/runtime-compatibility'
import { linearNotConnectedRecovery } from '../linear/linear-not-connected-recovery'
import { computerSidecarExitRecovery } from '../computer/computer-sidecar-exit-recovery'
import { isPathOutsideAllowedDirectoriesError } from '../../shared/file-access/local-file-access'
import { errorMessage } from '../../shared/errors/error-message'
import { FILE_OPEN_SYMLINK_HINT } from '../specs/file'
import { terminalHandleRecovery } from '../terminals/terminal-handle-recovery'
import { repoListNextStep } from '../projects/repo-list-next-step'

type ContextRecovery = { nextSteps: readonly string[] } & Record<string, unknown>

function contextRecovery(error: unknown, context: CliErrorContext): ContextRecovery | undefined {
  const code = cliErrorCode(error)
  if (code === 'selector_not_found' && context.worktreeSelector) {
    return worktreeSelectorRecovery(context.worktreeSelector, errorData(error), context)
  }
  // No selector can name one of two folders sharing an id; only the error's repair step applies.
  if (code === 'selector_ambiguous' && !isDuplicateFolderIdData(errorData(error))) {
    return selectorAmbiguityRecovery({
      repo: context.repoSelector,
      worktree: context.worktreeSelector,
      remoteServerSelected: context.remoteServerSelected
    })
  }
  if (code === 'linear_not_connected') {
    return linearNotConnectedRecovery(context.remoteServer)
  }
  const bareOpen = context.commandPath?.join(' ') === 'file open' && errorData(error) === undefined
  if (bareOpen && isPathOutsideAllowedDirectoriesError(error)) {
    return { nextSteps: [FILE_OPEN_SYMLINK_HINT] }
  }
  return terminalHandleRecovery(code, error, context)
}

function isDuplicateFolderIdData(data: unknown): boolean {
  return data !== null && typeof data === 'object' && 'duplicateFolderId' in data
}

function errorData(error: unknown): unknown {
  if (error instanceof RuntimeRpcFailureError) {
    return error.response.error.data
  }
  return error instanceof RuntimeClientError ? error.data : undefined
}

export function cliErrorCode(error: unknown): string | undefined {
  if (error instanceof RuntimeRpcFailureError) {
    return error.response.error.code
  }
  return error instanceof RuntimeClientError ? error.code : undefined
}

export function formatCliError(error: unknown, context: CliErrorContext = {}): string {
  const message = withInvokedCliCommandInNextStep(readableCliErrorMessage(error))
  // The host refuses an unknown --repo with only its wire code; --json keeps the code as sent.
  if (message === 'repo_not_found' && context.repoSelector) {
    return formatMessageWithNextSteps(`No project matches --repo "${context.repoSelector}".`, [
      repoListNextStep(context.remoteServer)
    ])
  }
  const selector = contextRecovery(error, context)
  const workspaceChoices =
    error instanceof RuntimeClientError &&
    !(error instanceof RuntimeRpcFailureError) &&
    error.code === 'selector_ambiguous'
      ? ambiguousWorkspaceChoices(error.data)
      : undefined
  if (workspaceChoices) {
    return formatMessageWithNextSteps(
      `${message}\nWorkspace choices (JSON data):\n${JSON.stringify(workspaceChoices, null, 2)}`,
      nextStepsFromData(errorData(error))
    )
  }
  if (selector) {
    return formatMessageWithNextSteps(
      message,
      nextStepsFromData(mergeContextRecovery(errorData(error), selector))
    )
  }
  if (error instanceof RuntimeClientError && error.code === 'runtime_unavailable') {
    if (hasOrchestrationRequestId(error.data)) {
      return message
    }
    return formatRuntimeUnavailableError(message, error)
  }
  // Match before generic recovery; flattened errors may retain only the conflict token.
  const conflict = automationOwnerConflictRecovery(matchAutomationOwnerConflict(error))
  if (conflict) {
    return formatMessageWithNextSteps(stripAutomationOwnerConflictCode(message), conflict.nextSteps)
  }
  const sidecarExit = computerSidecarExitRecovery(error, context)
  if (sidecarExit) {
    return formatMessageWithNextSteps(message, sidecarExit.nextSteps)
  }
  if (error instanceof RuntimeClientError) {
    const nextSteps = nextStepsFromData(error.data)
    if (nextSteps.length > 0) {
      return formatMessageWithNextSteps(message, nextSteps)
    }
    if (error.code === 'invalid_argument' && context.commandPath?.[0] === 'computer') {
      return formatMessageWithNextSteps(
        message,
        computerUseErrorRecoveryData('invalid_argument')?.nextSteps ?? []
      )
    }
  }
  if (error instanceof RuntimeRpcFailureError) {
    return formatMessageWithNextSteps(message, nextStepsFromData(error.response.error.data))
  }
  return message
}

function hasOrchestrationRequestId(data: unknown): boolean {
  return (
    data !== null &&
    typeof data === 'object' &&
    typeof (data as { orchestrationRequestId?: unknown }).orchestrationRequestId === 'string'
  )
}

function formatRuntimeUnavailableError(message: string, error: RuntimeClientError): string {
  const nextSteps = nextStepsFromData(error.data)
  if (nextSteps.length > 0) {
    return formatMessageWithNextSteps(message, nextSteps)
  }
  const command = resolveInvokedCliCommand()
  if (error instanceof RuntimeRpcFailureError) {
    return `${message}\nOrca is running but not ready for this yet. Wait a few seconds and retry; do not run '${command} open'. If it keeps failing and '${command} status --json' shows app.desktopWindowStatus "openable", Orca's window is closed: ask the user to reopen it.`
  }
  // Agents read this; a quit is not a crash, and the CLI works again once Orca is back.
  return `${message}\nOrca isn't running right now. Your terminal session is still running. Check '${command} status --json' and retry this command later. Run '${command} open' only if the user asks.`
}

// Streaming commands print one JSON object per line with --json, so their failure is one line too.
const JSON_LINES_COMMANDS = new Set(['plugin dev watch'])

const ORCHESTRATION_PAYLOAD_FLAGS = new Set([
  '--answer',
  '--body',
  '--message',
  '--note',
  '--payload',
  '--prompt',
  '--question',
  '--spec',
  '--subject',
  '--text'
])

function summarizeOrchestrationCommand(data: unknown): unknown {
  if (
    !data ||
    typeof data !== 'object' ||
    !('originalCommand' in data) ||
    !Array.isArray(data.originalCommand) ||
    !data.originalCommand.every((arg) => typeof arg === 'string')
  ) {
    return data
  }

  // Only redact the diagnostic copy. Recovery still carries the exact keyed retry command.
  const originalCommand = [...data.originalCommand]
  for (let index = 0; index < originalCommand.length; index += 1) {
    const arg = originalCommand[index]
    const equals = arg.indexOf('=')
    const flag = equals === -1 ? arg : arg.slice(0, equals)
    if (!ORCHESTRATION_PAYLOAD_FLAGS.has(flag)) {
      continue
    }
    if (equals !== -1) {
      originalCommand[index] = `${flag}=<${arg.length - equals - 1} chars>`
    } else {
      const next = originalCommand[index + 1]
      if (next !== undefined && !next.startsWith('--')) {
        index += 1
        originalCommand[index] = `<${next.length} chars>`
      }
    }
  }
  return { ...data, originalCommand }
}

export function reportCliError(error: unknown, json: boolean, context: CliErrorContext = {}): void {
  const selector = contextRecovery(error, context)
  const concise = context.conciseOrchestration
  if (json) {
    const response = cliErrorJsonResponse(error, context, selector)
    if (context.commandPath?.[0] === 'orchestration') {
      response.error.data = summarizeOrchestrationCommand(response.error.data)
    }
    console.log(
      concise
        ? JSON.stringify({ ok: false, error: response.error })
        : JSON_LINES_COMMANDS.has(context.commandPath?.join(' ') ?? '')
          ? JSON.stringify(response)
          : JSON.stringify(response, null, 2)
    )
    if (concise) {
      console.error(formatOrchestrationErrorLine(response.error.code, response.error.message))
    }
  } else if (concise) {
    // Recovery detail goes to stdout so stderr stays the one-line failure.
    const [first = '', ...detail] = formatCliError(error, context).split('\n')
    if (detail.length > 0) {
      console.log(detail.join('\n'))
    }
    console.error(formatOrchestrationErrorLine(cliErrorCode(error) ?? 'runtime_error', first))
  } else {
    console.error(formatCliError(error, context))
  }
}

// Agents that read only stderr, or pipe stdout through tail, must still see the failure.
export function formatOrchestrationErrorLine(
  code: string,
  message: string,
  level: 'error' | 'warning' = 'error'
): string {
  return `${level}: ${code}: ${message.split('\n')[0]}`
}

function cliErrorJsonResponse(
  error: unknown,
  context: CliErrorContext,
  selector: ContextRecovery | undefined
): RuntimeRpcFailure {
  if (error instanceof RuntimeRpcFailureError) {
    const sidecarExit = computerSidecarExitRecovery(error, context)
    const response = sidecarExit
      ? { ...error.response, error: { ...error.response.error, data: sidecarExit } }
      : withAutomationOwnerConflictRecovery(error.response)
    const message = withInvokedCliCommandInNextStep(response.error.message)
    const data = withInvokedCliCommandInErrorData(
      selector ? mergeContextRecovery(response.error.data, selector) : response.error.data
    )
    return { ...response, error: { ...response.error, message, data } }
  }
  return {
    id: 'local',
    ok: false,
    error: {
      code:
        matchAutomationOwnerConflict(error) ??
        (error instanceof RuntimeClientError ? error.code : 'runtime_error'),
      message: withInvokedCliCommandInNextStep(
        stripAutomationOwnerConflictCode(errorMessage(error))
      ),
      data: withInvokedCliCommandInErrorData(localCliErrorData(error, context))
    },
    _meta: {
      runtimeId: null
    }
  }
}

function withAutomationOwnerConflictRecovery(response: RuntimeRpcFailure): RuntimeRpcFailure {
  const code = matchAutomationOwnerConflict(response)
  const conflict = automationOwnerConflictRecovery(code)
  if (!conflict || !code) {
    return response
  }
  return {
    ...response,
    error: {
      ...response.error,
      // Restore conflict classification lost during transport flattening.
      code,
      message: stripAutomationOwnerConflictCode(response.error.message),
      data: response.error.data ?? conflict
    }
  }
}

function formatMessageWithNextSteps(message: string, nextSteps: readonly string[]): string {
  if (nextSteps.length === 0) {
    return message
  }
  return `${message}\n${nextSteps.map((step) => `Next step: ${withInvokedCliCommandInNextStep(step)}`).join('\n')}`
}

// Preserve both mutation request IDs and selector recovery hints.
function mergeContextRecovery(
  data: unknown,
  selector: ReturnType<typeof contextRecovery>
): unknown {
  if (!selector) {
    return data
  }
  if (
    data &&
    typeof data === 'object' &&
    'validSelectorForms' in data &&
    'nextSteps' in data &&
    Array.isArray(data.validSelectorForms) &&
    data.validSelectorForms.every((form: unknown) => typeof form === 'string') &&
    Array.isArray(data.nextSteps) &&
    data.nextSteps.every((step: unknown) => typeof step === 'string')
  ) {
    return data
  }
  if (data === null || typeof data !== 'object') {
    return selector
  }
  return {
    ...selector,
    ...data,
    nextSteps: [...selector.nextSteps, ...nextStepsFromData(data)]
  }
}

function nextStepsFromData(data: unknown): string[] {
  if (
    data &&
    typeof data === 'object' &&
    Array.isArray((data as { nextSteps?: unknown }).nextSteps)
  ) {
    return (data as { nextSteps: unknown[] }).nextSteps.filter(
      (step): step is string => typeof step === 'string'
    )
  }
  return []
}

function localCliErrorData(error: unknown, context: CliErrorContext): unknown {
  const sidecarExit = computerSidecarExitRecovery(error, context)
  if (sidecarExit) {
    return sidecarExit
  }
  const selector = contextRecovery(error, context)
  // Error-specific recovery takes precedence over the generic fallback.
  if (error instanceof RuntimeClientError && error.data !== undefined) {
    return mergeContextRecovery(error.data, selector)
  }
  if (selector) {
    return selector
  }
  const conflict = automationOwnerConflictRecovery(matchAutomationOwnerConflict(error))
  if (conflict) {
    return conflict
  }
  if (
    error instanceof RuntimeClientError &&
    error.code === 'invalid_argument' &&
    context.commandPath?.[0] === 'computer'
  ) {
    return computerUseErrorRecoveryData('invalid_argument')
  }
  return undefined
}
