/** A catalog read refused by the host, or a reply no catalog can be built from; `code` is shown verbatim (STA-3123). */
export class WorktreeCatalogReadError extends Error {
  constructor(
    readonly code: string,
    readonly retryable?: boolean
  ) {
    super(`worktree catalog read failed: ${code}`)
  }
}

const TERMINAL_PAGE_BOUNDS = new Set([
  'page_row_too_large',
  'page_envelope_too_large',
  'page_catalog_too_large',
  'page_limit_capacity',
  'page_reply_over_budget',
  'legacy_reply_too_large'
])

export function isTerminalWorktreePageBound(error: unknown): error is WorktreeCatalogReadError {
  return (
    error instanceof WorktreeCatalogReadError &&
    error.retryable !== true &&
    TERMINAL_PAGE_BOUNDS.has(error.code)
  )
}
