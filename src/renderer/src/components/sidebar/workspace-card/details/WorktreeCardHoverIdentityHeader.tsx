import React from 'react'
import { cn } from '@/lib/class-names'
import { Badge } from '@/components/ui/badge'
import { WorktreeTitleInlineRename } from '../identity/WorktreeTitleInlineRename'

type WorktreeCardHoverIdentityHeaderProps = {
  branchName?: string
  workspaceTitle?: string
  /** Set where the card's own host badge can give way to its title. */
  hostName?: string
  identityOrder: 'workspace-first' | 'branch-first'
  workspaceTitleRenameDisabled: boolean
  onRenameWorkspaceTitle?: (displayName: string) => Promise<void> | void
  onWorkspaceTitleEditingChange?: (editing: boolean) => void
}

export function WorktreeCardHoverIdentityHeader({
  branchName,
  workspaceTitle,
  hostName,
  identityOrder,
  workspaceTitleRenameDisabled,
  onRenameWorkspaceTitle,
  onWorkspaceTitleEditingChange
}: WorktreeCardHoverIdentityHeaderProps): React.JSX.Element | null {
  const branchIdentity = branchName ? (
    <div
      className={cn(
        // The hover panel must reveal full branch names, so wrap instead of truncating.
        'break-words font-mono text-[11px] leading-snug text-muted-foreground',
        identityOrder === 'workspace-first' && 'mt-1'
      )}
    >
      {branchName}
    </div>
  ) : null
  const workspaceIdentity =
    workspaceTitle && workspaceTitle !== branchName ? (
      onRenameWorkspaceTitle ? (
        <WorktreeTitleInlineRename
          displayName={workspaceTitle}
          disabled={workspaceTitleRenameDisabled}
          editingPresentation="field"
          wrapTitle
          className={cn(
            'cursor-text text-[13px] font-semibold leading-snug text-foreground',
            identityOrder === 'branch-first' && 'mt-1'
          )}
          editingClassName={cn(
            '-mx-1.5 w-[calc(100%+0.75rem)] cursor-text text-[13px] leading-snug',
            identityOrder === 'branch-first' && 'mt-1'
          )}
          onEditingChange={onWorkspaceTitleEditingChange}
          onRename={onRenameWorkspaceTitle}
        />
      ) : (
        <div
          className={cn(
            'break-words text-[13px] font-semibold leading-snug text-foreground',
            identityOrder === 'branch-first' && 'mt-1'
          )}
        >
          {workspaceTitle}
        </div>
      )
    ) : null

  if (!branchIdentity && !workspaceIdentity) {
    return null
  }

  return (
    // Keep hover titles flush so they read as headings rather than inset metadata sections.
    <div className="min-w-0" data-worktree-hover-identity-header="">
      {identityOrder === 'branch-first' ? branchIdentity : workspaceIdentity}
      {identityOrder === 'branch-first' ? workspaceIdentity : branchIdentity}
      {hostName ? (
        // Names the host in full, so a long one wraps instead of truncating like the card's badge.
        <Badge
          variant="hostContext"
          className="mt-1.5 h-auto max-w-full whitespace-normal"
          title={hostName}
        >
          <span className="min-w-0 wrap-anywhere">{hostName}</span>
        </Badge>
      ) : null}
    </div>
  )
}
