import React from 'react'
import { cn } from '@/lib/class-names'
import { WorktreeTitleInlineRename } from '../identity/WorktreeTitleInlineRename'

type WorktreeCardHoverIdentityHeaderProps = {
  branchName?: string
  workspaceTitle?: string
  identityNotes?: readonly string[]
  renameFrom?: string
  identityOrder: 'workspace-first' | 'branch-first'
  workspaceTitleRenameDisabled: boolean
  onRenameWorkspaceTitle?: (displayName: string) => Promise<void> | void
  onWorkspaceTitleEditingChange?: (editing: boolean) => void
}

export function WorktreeCardHoverIdentityHeader({
  branchName,
  workspaceTitle,
  identityNotes,
  renameFrom,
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
          renameFrom={renameFrom}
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

  if (!branchIdentity && !workspaceIdentity && !identityNotes?.length) {
    return null
  }

  return (
    // Keep hover titles flush so they read as headings rather than inset metadata sections.
    <div className="min-w-0" data-worktree-hover-identity-header="">
      {identityOrder === 'branch-first' ? branchIdentity : workspaceIdentity}
      {identityNotes?.map((note) => (
        <div
          key={note}
          className="break-words text-xs leading-snug text-muted-foreground not-first:mt-1"
        >
          {note}
        </div>
      ))}
      {identityOrder === 'branch-first' ? workspaceIdentity : branchIdentity}
    </div>
  )
}
