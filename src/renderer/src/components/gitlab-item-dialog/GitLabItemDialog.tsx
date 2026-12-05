import { useCallback, useMemo } from 'react'
import { getTaskSourceCacheScope } from '../../../../shared/work-items/task-source-context'
import { folderWorkspaceToWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { findGitLabWorkItemWorkspaceAttachment } from '@/lib/work-items/gitlab/gitlab-work-item-workspace-attachment'
import { getWorktreeAttachmentLabel } from '@/lib/workspace/display/worktree-attachment-label'
import { useAppStore } from '@/store/index'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { GitLabItemDialogView } from './gitlab-item-dialog-view'
import type { GitLabDialogRepoSelector, GitLabItemDialogProps } from './gitlab-item-dialog-types'
import { useGitLabDetailsEditing } from './use-gitlab-details-editing'
import {
  useGitLabItemDetailsEffect,
  useGitLabItemScopeResetEffect
} from './use-gitlab-item-dialog-effects'
import { useGitLabItemDialogState } from './use-gitlab-item-dialog-state'
import { useGitLabPipelineActions } from './use-gitlab-pipeline-actions'
import { useGitLabPrimaryActions } from './use-gitlab-primary-actions'
import { useGitLabReviewActions } from './use-gitlab-review-actions'

export default function GitLabItemDialog({
  item,
  repoPath,
  repoId,
  sourceContext,
  onClose,
  onOpenWorkspace,
  onCreateWorkspace
}: GitLabItemDialogProps) {
  const itemId = item?.id ?? null
  const allWorktrees = useAllWorktrees()
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const attachmentWorkspaces = useMemo(
    () => [...allWorktrees, ...folderWorkspaces.map(folderWorkspaceToWorktree)],
    [allWorktrees, folderWorkspaces]
  )
  const attachedWorkspace = useMemo(
    () =>
      item
        ? findGitLabWorkItemWorkspaceAttachment(attachmentWorkspaces, {
            ...item,
            repoId: repoId ?? item.repoId
          })
        : null,
    [attachmentWorkspaces, item, repoId]
  )
  const attachedWorkspaceLabel = attachedWorkspace
    ? getWorktreeAttachmentLabel(attachedWorkspace)
    : null
  // Why: one owner for provider-scoped state — the target the selector routes to (task source, GitLab
  // project, item and repo); a provider id or IID alone repeats across sources and instances.
  const detailsOwner = item
    ? [
        sourceContext ? getTaskSourceCacheScope(sourceContext) : '',
        item.projectRef ? `${item.projectRef.host}/${item.projectRef.path}` : '',
        item.type,
        item.number,
        itemId,
        item.repoHostId ?? '',
        repoId ?? '',
        repoPath ?? ''
      ].join('\0')
    : null
  const state = useGitLabItemDialogState(itemId, detailsOwner)
  const { setRefreshNonce } = state
  const repoSelector = useMemo<GitLabDialogRepoSelector | null>(() => {
    if (!repoPath) {
      return null
    }
    return {
      repoPath,
      ...(repoId ? { repoId } : {}),
      ...(sourceContext ? { sourceContext } : {})
    }
  }, [repoId, repoPath, sourceContext])
  const updateCommentDraft = state.updateCommentDraft

  useGitLabItemDetailsEffect(item, repoSelector, state)
  useGitLabItemScopeResetEffect(detailsOwner, state)

  const handleRefresh = useCallback(() => {
    setRefreshNonce((n) => n + 1)
  }, [setRefreshNonce])
  const detailsEditing = useGitLabDetailsEditing(item, repoSelector, state, handleRefresh)
  const pipelineActions = useGitLabPipelineActions(item, repoSelector, state, handleRefresh)
  const reviewActions = useGitLabReviewActions(item, repoSelector, state, handleRefresh)
  const primaryActions = useGitLabPrimaryActions(item, itemId, repoSelector, state, handleRefresh)

  return (
    <GitLabItemDialogView
      item={item}
      onClose={onClose}
      onOpenWorkspace={onOpenWorkspace}
      onCreateWorkspace={onCreateWorkspace}
      attachedWorkspace={attachedWorkspace}
      attachedWorkspaceLabel={attachedWorkspaceLabel}
      state={state}
      detailsEditing={detailsEditing}
      pipelineActions={pipelineActions}
      primaryActions={primaryActions}
      reviewActions={reviewActions}
      handleRefresh={handleRefresh}
      updateCommentDraft={updateCommentDraft}
    />
  )
}
