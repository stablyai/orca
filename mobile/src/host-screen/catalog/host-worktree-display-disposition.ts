import type { WorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import { areWorktreeListsEqual } from '../../worktree/catalog/worktree-list-snapshot'
import type { SectionRepo, Worktree } from '../../worktree/workspace-list/workspace-list-types'
import {
  hostCatalogDependencies,
  type HostRepoContradictions
} from '../workspace-list/host-catalog-dependencies'
import {
  catalogDisplayCanAdvance,
  worktreeDisplayComplete,
  type HostCatalogFailure,
  type HostWorktreeDisplay,
  type WorktreeCatalogModalAnswer
} from './host-worktree-display'

type Snapshot = {
  value: WorktreeCatalogSnapshot
  readAt: number
  restored: boolean
}
type Disposition =
  | { kind: 'success' }
  | { kind: 'failure'; error: HostCatalogFailure; background: boolean }
  | { kind: 'pending' }

export function advanceHostWorktreeDisplay(args: {
  display: HostWorktreeDisplay
  owner: WorktreeCatalogModalAnswer
  modalOpen: boolean
  modalAnswer?: WorktreeCatalogModalAnswer
  snapshot?: Snapshot
  disposition: Disposition
  transientRows?: Worktree[]
  answeredRepos?: readonly SectionRepo[]
  contradictions?: HostRepoContradictions
}): { display: HostWorktreeDisplay; admittedRows?: Worktree[]; lastKnownRows?: Worktree[] } {
  const { owner, modalOpen, modalAnswer, snapshot, disposition, transientRows } = args
  let next = args.display
  let admittedRows: Worktree[] | undefined
  let lastKnownRows: Worktree[] | undefined
  if (!catalogDisplayCanAdvance(modalOpen, owner, modalAnswer)) {
    return { display: next }
  }

  if (snapshot && (disposition.kind === 'success' || snapshot.readAt > (next.readAt ?? 0))) {
    const { value, restored, readAt } = snapshot
    const source = restored ? 'restored' : value.paged ? 'live' : 'legacy'
    if (
      next.readAt !== readAt ||
      next.dataUpdateCount !== owner.dataUpdateCount ||
      next.source !== source ||
      next.listing !== value.listing
    ) {
      const rows = areWorktreeListsEqual(next.rows, value.worktrees)
        ? next.rows
        : [...value.worktrees]
      next = {
        rows,
        listing: value.listing,
        source,
        readAt,
        dataUpdateCount: owner.dataUpdateCount
      }
      lastKnownRows = rows
      admittedRows = restored ? undefined : rows
    }
  }

  if (
    !modalOpen &&
    (next.source === 'transient' || (next.source === 'restored' && next.rows.length === 0))
  ) {
    if (transientRows && transientRows !== next.rows) {
      next = { ...next, source: 'transient', rows: transientRows }
    } else if (!transientRows && next.source === 'transient') {
      next = { ...next, source: 'restored', rows: [] }
    }
  }

  if (disposition.kind === 'success' && next.source !== 'restored' && next.failure) {
    next = { ...next, failure: undefined }
  } else if (disposition.kind === 'failure') {
    const { error, background } = disposition
    const silent =
      background &&
      error.retryable &&
      next.source === 'live' &&
      worktreeDisplayComplete(next) &&
      hostCatalogDependencies(next, args.answeredRepos, args.contradictions).mismatched.size === 0
    if (
      !silent &&
      (next.failure?.code !== error.code || next.failure.retryable !== error.retryable)
    ) {
      next = { ...next, failure: error }
    }
  }

  return { display: next, admittedRows, lastKnownRows }
}
