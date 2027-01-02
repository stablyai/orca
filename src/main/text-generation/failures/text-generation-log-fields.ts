import type { TextGenerationOperation } from '../source-control-text-generation-types'

// Failure logs carry fixed metadata only: these values come from closed sets or numbers.
const OPERATION_LOG_NAME = Object.freeze({
  'commit-message': 'commit-message',
  'pull-request-fields': 'pull-request-fields',
  'branch-name': 'branch-name',
  'jira-issue-summary': 'jira-issue-summary',
  'conversation-name': 'conversation-name',
  'bot-suggestions': 'bot-suggestions',
  'dictation-cleanup': 'dictation-cleanup',
  'prompt-suggestion': 'prompt-suggestion',
  'permission-review': 'permission-review'
} as const) satisfies Readonly<Record<TextGenerationOperation, string>>

function isLoggedOperation(value: string): value is TextGenerationOperation {
  return Object.hasOwn(OPERATION_LOG_NAME, value)
}

export function operationLogName(value: unknown): string {
  // typeof first: Object.hasOwn coerces a non-string key, which can call a custom toString.
  return typeof value === 'string' && isLoggedOperation(value)
    ? OPERATION_LOG_NAME[value]
    : 'unknown'
}

export function exitCodeLogValue(code: unknown): number | null {
  return typeof code === 'number' && Number.isSafeInteger(code) ? code : null
}

/** A fixed message plus the operation name, never the error: spawn errors can carry argv and paths. */
export function logLocalGeneratorFailure(message: string, operation: unknown): void {
  console.error(message, { operation: operationLogName(operation) })
}
