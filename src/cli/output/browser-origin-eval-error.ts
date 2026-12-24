import {
  isBrowserOriginEvalCommand,
  originEvalOutcome,
  originEvalPublicError
} from '../../shared/browser/automation/browser-eval-origin'
import { RuntimeClientError } from '../runtime/connection/types'

export function reportBrowserOriginEvalError(
  path: readonly string[] | undefined,
  error: unknown
): boolean {
  if (!path || !isBrowserOriginEvalCommand(path)) {
    return false
  }
  const clientError = error instanceof RuntimeClientError ? error : undefined
  const failure = originEvalPublicError(
    clientError?.code,
    originEvalOutcome(clientError?.data) ?? false
  )
  console.log(JSON.stringify({ ok: false, error: failure }))
  return true
}
