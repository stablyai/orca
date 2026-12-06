import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostedWorktreeListing } from '../../worktree/catalog/hosted-worktree-catalog-listing'
import { WorktreeCatalogReadError } from '../../worktree/catalog/worktree-catalog-read-error'

export type HostWorktreeDisplay = {
  rows: Worktree[]
  source: 'live' | 'legacy' | 'restored' | 'transient'
  listing?: HostedWorktreeListing
  readAt?: number
  dataUpdateCount?: number
  failure?: HostCatalogFailure
}

export type HostCatalogFailure = { code: string; retryable: boolean }

export type WorktreeCatalogModalAnswer = {
  hostId: string
  connection: string | undefined
  dataUpdateCount: number | undefined
  errorUpdateCount: number | undefined
}

export function catalogDisplayCanAdvance(
  modalOpen: boolean,
  current: WorktreeCatalogModalAnswer,
  allowed: WorktreeCatalogModalAnswer | undefined
): boolean {
  return (
    !modalOpen ||
    (allowed?.hostId === current.hostId &&
      allowed.connection === current.connection &&
      allowed.dataUpdateCount === current.dataUpdateCount &&
      allowed.errorUpdateCount === current.errorUpdateCount)
  )
}

const TERMINAL_FAILURES = new Set([
  'invalid_argument',
  'invalid_response',
  'page_undeliverable',
  'page_owner_required',
  'page_row_too_large',
  'page_envelope_too_large',
  'page_limit_capacity',
  'page_reply_over_budget',
  'page_catalog_too_large',
  'page_bound_internal',
  'page_internal'
])

export function hostCatalogFailure(error: unknown, code: string): HostCatalogFailure {
  return {
    code,
    retryable:
      error instanceof WorktreeCatalogReadError && error.retryable !== undefined
        ? error.retryable
        : !TERMINAL_FAILURES.has(code)
  }
}

export function worktreeDisplayComplete(display: HostWorktreeDisplay): boolean {
  const listing = display.listing
  if (!listing || listing.truncated) {
    return false
  }
  if (listing.mode === 'legacy') {
    return true
  }
  return !!listing.coverage && !listing.coverage.overflow && listing.coverage.unknown.length === 0
}

export function worktreeDisplayAdmitted(display: HostWorktreeDisplay): boolean {
  return display.source === 'live' || display.source === 'legacy'
}

export function worktreeDisplayEmpty(display: HostWorktreeDisplay): boolean {
  return (
    worktreeDisplayAdmitted(display) &&
    display.listing?.totalCount === 0 &&
    worktreeDisplayComplete(display)
  )
}
