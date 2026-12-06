import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostedWorktreeListing } from '../../worktree/catalog/hosted-worktree-catalog-listing'
import { worktreeCatalogErrorRetryable } from '../../worktree/catalog/worktree-catalog-read-error'

export type HostWorktreeDisplay = {
  rows: Worktree[]
  source: 'live' | 'legacy' | 'restored' | 'transient'
  listing?: HostedWorktreeListing
  readAt?: number
  dataUpdateCount?: number
  failure?: HostCatalogFailure
}

export type HostCatalogFailure = { code: string; retryable: boolean }

const MANUAL_RECOVERY_CODES = new Set([
  'invalid_response',
  'page_internal',
  'page_bound_internal',
  'page_undeliverable'
])
const TRANSIENT_RECOVERY_CODES = new Set([
  'page_busy',
  'page_limit_time',
  'network_error',
  'page_cursor_expired',
  'page_cursor_mismatch',
  'legacy_reply_too_large'
])

export function canRetryHostCatalogFailure(failure: HostCatalogFailure): boolean {
  return (
    MANUAL_RECOVERY_CODES.has(failure.code) ||
    (failure.retryable && TRANSIENT_RECOVERY_CODES.has(failure.code))
  )
}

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

export function hostCatalogFailure(error: unknown, code: string): HostCatalogFailure {
  return { code, retryable: worktreeCatalogErrorRetryable(error, code) }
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
    !display.failure &&
    worktreeDisplayAdmitted(display) &&
    display.listing?.totalCount === 0 &&
    worktreeDisplayComplete(display)
  )
}
