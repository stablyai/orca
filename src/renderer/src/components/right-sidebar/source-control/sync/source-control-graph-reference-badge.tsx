import React from 'react'
import { CircleDot, Cloud, GitBranch, GitCommitHorizontal, Tag } from 'lucide-react'
import type {
  GitHistoryGraphColorId,
  GitHistoryItemRef
} from '../../../../../../shared/git/history/git-history-types'
import { cn } from '@/lib/class-names'

const LOCAL_BRANCH_PALETTE: readonly GitHistoryGraphColorId[] = [
  'git-graph-ref',
  'git-graph-lane-4',
  'git-graph-lane-1',
  'git-graph-lane-3'
]

const REMOTE_BRANCH_PALETTE: readonly GitHistoryGraphColorId[] = [
  'git-graph-remote-ref',
  'git-graph-lane-2',
  'git-graph-base-ref'
]

function hashName(value: string): number {
  let hash = 0
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0
  }
  return hash
}

function branchLeafName(reference: GitHistoryItemRef): string {
  if (reference.id.startsWith('refs/heads/')) {
    return reference.id.slice('refs/heads/'.length)
  }
  const remoteBranch = /^refs\/remotes\/[^/]+\/(.+)$/.exec(reference.id)?.[1]
  return remoteBranch ?? reference.name
}

export function gitReferenceColor(reference: GitHistoryItemRef): GitHistoryGraphColorId {
  if (reference.color) {
    return reference.color
  }
  const isRemote =
    reference.category === 'remote branches' || reference.id.startsWith('refs/remotes/')
  if (isRemote) {
    return REMOTE_BRANCH_PALETTE[
      hashName(branchLeafName(reference)) % REMOTE_BRANCH_PALETTE.length
    ]!
  }
  const isLocal = reference.category === 'branches' || reference.id.startsWith('refs/heads/')
  if (isLocal) {
    return LOCAL_BRANCH_PALETTE[hashName(branchLeafName(reference)) % LOCAL_BRANCH_PALETTE.length]!
  }
  return 'git-graph-base-ref'
}

export type GitReferenceBadgeStyle = React.CSSProperties & Record<'--reference-color', string>

export function gitReferenceBadgeStyle(reference: GitHistoryItemRef): GitReferenceBadgeStyle {
  return {
    '--reference-color': `var(--${gitReferenceColor(reference)})`,
    borderColor: 'color-mix(in srgb, var(--reference-color) 42%, var(--border))',
    backgroundColor: 'color-mix(in srgb, var(--reference-color) 16%, var(--background))'
  }
}

export function SourceControlGraphReferenceBadge({
  reference,
  currentRefId,
  compact = false
}: {
  reference: GitHistoryItemRef
  currentRefId?: string
  compact?: boolean
}): React.JSX.Element {
  const isCurrent = reference.id === currentRefId
  const isRemote =
    reference.category === 'remote branches' || reference.id.startsWith('refs/remotes/')
  const isLocal = reference.category === 'branches' || reference.id.startsWith('refs/heads/')
  const isTag = reference.category === 'tags' || reference.id.startsWith('refs/tags/')

  return (
    <span
      title={reference.name}
      style={gitReferenceBadgeStyle(reference)}
      className={cn(
        'inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border px-1.5 py-0.5 text-2xs text-foreground',
        compact && 'max-w-24 shrink-0',
        isCurrent && 'font-medium'
      )}
    >
      {isCurrent ? (
        <CircleDot
          aria-hidden="true"
          className="size-3 shrink-0 text-[color:var(--reference-color)]"
        />
      ) : isRemote ? (
        <Cloud aria-hidden="true" className="size-3 shrink-0 text-[color:var(--reference-color)]" />
      ) : isLocal ? (
        <GitBranch
          aria-hidden="true"
          className="size-3 shrink-0 text-[color:var(--reference-color)]"
        />
      ) : isTag ? (
        <Tag aria-hidden="true" className="size-3 shrink-0 text-[color:var(--reference-color)]" />
      ) : (
        <GitCommitHorizontal
          aria-hidden="true"
          className="size-3 shrink-0 text-[color:var(--reference-color)]"
        />
      )}
      <span className="truncate">{reference.name}</span>
    </span>
  )
}
