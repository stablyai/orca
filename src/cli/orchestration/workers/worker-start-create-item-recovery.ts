// Uncertainty classification and recovery-command rewriting for `worker-start --create-item-*`.
import type { BotItem, BotItemStatus } from '../../../shared/bots/bot-items'
import { hasNoEffects, isRequestUnsent } from '../../runtime/connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from '../../runtime/connection/types'
import { renderCommand } from '../recovery/orchestration-mutation-recovery'
import { recoverableOrchestrationArgs } from '../recovery/orchestration-recovery-command'
import type { CreatedBotItemReceipt } from './worker-output'

export type CreatedItemFailureOutcome =
  | { canceled: true }
  | { canceled: false; cancelError: string; status?: string }
  | { cancelUnconfirmed: true; cancelError: string; status?: string }
  | { retained: true; status?: string }

const CREATE_ITEM_VALUE_FLAGS = new Set([
  '--create-item-title',
  '--create-item-done-means',
  '--create-item-done-means-file',
  '--create-item-description',
  '--create-item-description-file',
  '--item'
])

const UNCERTAIN_WORKER_START_CODES = new Set([
  'runtime_unavailable',
  'remote_runtime_unavailable',
  'runtime_timeout',
  'invalid_runtime_response',
  'delivery_in_progress'
])

const STDIN_RETRY_HINT = 'Pipe the same input into the retry again; it reads stdin.'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function cliItemStatus(status: BotItemStatus): string {
  return status === 'working' ? 'in_progress' : status
}

function hasCreateItemArg(args: readonly string[]): boolean {
  return args.some(
    (arg) =>
      arg.startsWith('--create-item-') &&
      (CREATE_ITEM_VALUE_FLAGS.has(arg) ||
        CREATE_ITEM_VALUE_FLAGS.has(arg.slice(0, Math.max(0, arg.indexOf('=')))))
  )
}

function readsStdinFileFlag(args: readonly string[]): boolean {
  return args.some((arg, index) => arg === '-' && /^--[\w-]+-file$/.test(args[index - 1] ?? ''))
}

/**
 * True when an error leaves the host-side `orchestration.workerStart` outcome unconfirmed, so
 * canceling the newly created item could race an in-flight dispatch and break item linking.
 */
export function isUncertainWorkerStartError(error: unknown): boolean {
  if (isRequestUnsent(error)) {
    return false
  }
  if (!(error instanceof RuntimeClientError)) {
    return true
  }
  if (hasNoEffects(error.data)) {
    return false
  }
  if (UNCERTAIN_WORKER_START_CODES.has(error.code)) {
    return true
  }
  if (isRecord(error.data) && isRecord(error.data.recovery)) {
    const disposition = error.data.recovery.disposition
    if (disposition === 'outcome_unknown' || disposition === 'in_progress') {
      return true
    }
  }
  return false
}

/**
 * Replaces `--create-item-*` flags with `--item <number>` so keyed retry commands reuse the
 * already-created item instead of tripping the `--create-item-*` + `--retry-request` guard.
 */
export function replaceCreateItemFlagsWithItem(
  args: readonly string[],
  itemNumber: number
): string[] {
  const cleaned: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (CREATE_ITEM_VALUE_FLAGS.has(arg)) {
      index += 1
      continue
    }
    const eqIndex = arg.indexOf('=')
    if (eqIndex > 0 && CREATE_ITEM_VALUE_FLAGS.has(arg.slice(0, eqIndex))) {
      continue
    }
    cleaned.push(arg)
  }
  const retryIndex = cleaned.findIndex(
    (arg) => arg === '--retry-request' || arg.startsWith('--retry-request=')
  )
  const itemArgs = ['--item', String(itemNumber)]
  if (retryIndex !== -1) {
    return [...cleaned.slice(0, retryIndex), ...itemArgs, ...cleaned.slice(retryIndex)]
  }
  return [...cleaned, ...itemArgs]
}

export function buildCreatedBotItemReceipt(
  item: BotItem,
  options: {
    status?: string
    outcome?: CreatedItemFailureOutcome
  } = {}
): CreatedBotItemReceipt {
  const { outcome } = options
  if (outcome) {
    if ('retained' in outcome) {
      return {
        number: item.number,
        uid: item.uid,
        title: item.title,
        status: outcome.status ?? 'unconfirmed',
        retained: true
      }
    }
    if ('cancelUnconfirmed' in outcome) {
      return {
        number: item.number,
        uid: item.uid,
        title: item.title,
        status: outcome.status ?? 'unconfirmed',
        cancelError: outcome.cancelError
      }
    }
    return {
      number: item.number,
      uid: item.uid,
      title: item.title,
      status: outcome.canceled ? 'canceled' : (outcome.status ?? cliItemStatus(item.status)),
      canceled: outcome.canceled,
      ...(outcome.canceled ? {} : { cancelError: outcome.cancelError })
    }
  }
  return {
    number: item.number,
    uid: item.uid,
    title: item.title,
    status: options.status ?? cliItemStatus(item.status)
  }
}

function rewriteRecoveryFields(
  message: string,
  data: Record<string, unknown>,
  itemNumber: number,
  itemCanceled: boolean
): { message: string; data: Record<string, unknown> } {
  const originalCommand = isStringArray(data.originalCommand) ? data.originalCommand : undefined
  const recovery = isRecord(data.recovery) ? data.recovery : undefined
  const oldRetryCommand =
    recovery && isStringArray(recovery.retryCommand) ? recovery.retryCommand : undefined
  if (
    !(originalCommand && hasCreateItemArg(originalCommand)) &&
    !(oldRetryCommand && hasCreateItemArg(oldRetryCommand))
  ) {
    return { message, data }
  }
  const newOriginalCommand =
    originalCommand && !itemCanceled
      ? replaceCreateItemFlagsWithItem(originalCommand, itemNumber)
      : originalCommand
  const newRetryCommand = oldRetryCommand
    ? itemCanceled
      ? recoverableOrchestrationArgs(oldRetryCommand)
      : replaceCreateItemFlagsWithItem(oldRetryCommand, itemNumber)
    : undefined

  let updatedMessage = message
  let updatedSteps = isStringArray(data.nextSteps) ? [...data.nextSteps] : undefined
  if (oldRetryCommand && newRetryCommand) {
    const oldRendered = renderCommand(oldRetryCommand)
    const newRendered = renderCommand(newRetryCommand)
    if (oldRendered !== newRendered) {
      updatedMessage = updatedMessage.replaceAll(oldRendered, newRendered)
      if (updatedSteps) {
        updatedSteps = updatedSteps.map((step) => step.replaceAll(oldRendered, newRendered))
      }
    }
    if (readsStdinFileFlag(oldRetryCommand) && !readsStdinFileFlag(newRetryCommand)) {
      updatedMessage = updatedMessage
        .split('\n')
        .filter((line) => line !== STDIN_RETRY_HINT)
        .join('\n')
      if (updatedSteps) {
        updatedSteps = updatedSteps.filter((step) => step !== STDIN_RETRY_HINT)
      }
    }
  }

  return {
    message: updatedMessage,
    data: {
      ...data,
      ...(newOriginalCommand ? { originalCommand: newOriginalCommand } : {}),
      ...(recovery
        ? {
            recovery: {
              ...recovery,
              ...(newRetryCommand ? { retryCommand: newRetryCommand } : {})
            }
          }
        : {}),
      ...(updatedSteps ? { nextSteps: updatedSteps } : {})
    }
  }
}

export function augmentWorkerStartErrorWithCreatedItem(
  error: unknown,
  item: BotItem,
  outcome: CreatedItemFailureOutcome
): RuntimeClientError {
  const itemReusable = 'retained' in outcome || ('canceled' in outcome && !outcome.canceled)
  const createdItem = buildCreatedBotItemReceipt(item, { outcome })
  const note =
    'retained' in outcome
      ? `Created item ${item.number} ${JSON.stringify(item.title)} was kept open because the worker start outcome is still unconfirmed.`
      : 'cancelUnconfirmed' in outcome
        ? `Created item ${item.number} ${JSON.stringify(item.title)} cancellation is unconfirmed (${outcome.cancelError}); check its status before reusing or canceling.`
        : outcome.canceled
          ? `Created item ${item.number} ${JSON.stringify(item.title)} was canceled because worker start failed.`
          : `Created item ${item.number} ${JSON.stringify(item.title)} remains open because cleanup failed: ${outcome.cancelError}`
  const recoveryStep =
    'cancelUnconfirmed' in outcome
      ? `Check item ${item.number} with \`orca bot item show ${item.number}\` before reusing it with --item ${item.number} or canceling it.`
      : 'canceled' in outcome && !outcome.canceled
        ? `Reuse item ${item.number} with --item ${item.number} or cancel it with \`orca bot item cancel ${item.number} --reason "Worker start failed"\`.`
        : undefined

  const mergeDataAndMessage = (
    rawMessage: string,
    existing: unknown
  ): { message: string; data: Record<string, unknown> } => {
    const base = isRecord(existing) ? existing : {}
    const rewritten = rewriteRecoveryFields(rawMessage, base, item.number, !itemReusable)
    const existingSteps = isStringArray(rewritten.data.nextSteps) ? rewritten.data.nextSteps : []
    return {
      message: `${rewritten.message}\n${note}`,
      data: {
        ...rewritten.data,
        createdItem,
        ...(recoveryStep ? { nextSteps: [...existingSteps, recoveryStep] } : {})
      }
    }
  }

  if (error instanceof RuntimeRpcFailureError) {
    const { message, data } = mergeDataAndMessage(
      error.response.error.message,
      error.response.error.data
    )
    return new RuntimeRpcFailureError({
      ...error.response,
      error: { ...error.response.error, message, data }
    })
  }
  if (error instanceof RuntimeClientError) {
    const { message, data } = mergeDataAndMessage(error.message, error.data)
    return new RuntimeClientError(error.code, message, data)
  }
  const rawMessage = error instanceof Error ? error.message : String(error)
  const { message, data } = mergeDataAndMessage(rawMessage, undefined)
  return new RuntimeClientError('runtime_error', message, data)
}
