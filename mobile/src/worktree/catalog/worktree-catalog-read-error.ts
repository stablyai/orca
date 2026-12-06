import { RpcIncompatibleReplyError } from '../../transport/rpc/rpc-incompatible-reply-error'

/** A catalog read refused by the host, or a reply no catalog can be built from; `code` is shown verbatim (STA-3123). */
export class WorktreeCatalogReadError extends Error {
  constructor(
    readonly code: string,
    readonly retryable?: boolean
  ) {
    super(`worktree catalog read failed: ${code}`)
  }
}

const TERMINAL_CATALOG_CODES = new Set([
  'invalid_argument',
  'invalid_response',
  'page_undeliverable',
  'page_owner_required',
  'page_row_too_large',
  'page_envelope_too_large',
  'page_catalog_too_large',
  'page_limit_capacity',
  'page_reply_over_budget',
  'page_bound_internal',
  'page_internal',
  'legacy_reply_too_large'
])

export function worktreeCatalogErrorRetryable(error: unknown, code: string): boolean {
  return error instanceof WorktreeCatalogReadError && error.retryable !== undefined
    ? error.retryable
    : !TERMINAL_CATALOG_CODES.has(code)
}

export function isTerminalWorktreeCatalogError(error: unknown): boolean {
  return (
    error instanceof RpcIncompatibleReplyError ||
    (error instanceof WorktreeCatalogReadError && !worktreeCatalogErrorRetryable(error, error.code))
  )
}
