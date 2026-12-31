import type { GitHubProjectViewError } from '#shared/github/projects/project-result-types'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import { compactIpcErrorMessage } from '@/runtime/errors/ipc-error'

/** Turns a rejected edit request into the failed result GitHub errors already return. */
export function rejectedProjectEdit(error: unknown): { ok: false; error: GitHubProjectViewError } {
  const message = error instanceof Error ? error.message : error
  const detail =
    typeof message === 'string'
      ? ellipsizeCodeUnits(compactIpcErrorMessage(message) ?? '', 200)
      : ''
  return {
    ok: false,
    error: { type: 'unknown', reason: 'request_failed', message: detail, detail }
  }
}
