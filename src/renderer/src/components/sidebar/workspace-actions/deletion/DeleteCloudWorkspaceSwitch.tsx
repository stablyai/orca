// @protected-copy: stands in for the delete dialog's heading, summary and footer (its siblings stay protected).
// Drop-ins for DeleteWorktreeDialog's heading, changes summary and footer: one Orca Cloud workspace
// gets its own copy, Archive instead, and no Force step when it's asleep; everything else renders
// the dialog's own parts unchanged.
import { appStoreActions } from '@/store/actions'
import type React from 'react'
import { useIsCloudWorkspace } from '@/lib/orca-cloud/orca-cloud-workspace-store'
import { DeleteWorktreeDialogFooter as LocalDeleteWorktreeDialogFooter } from './DeleteWorktreeDialogFooter'
import { DeleteWorktreeDialogHeading as LocalDeleteWorktreeDialogHeading } from './DeleteWorktreeDialogDescription'
import { DeleteWorktreeChangesSummary as LocalDeleteWorktreeChangesSummary } from './DeleteWorktreeChangesSummary'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  archiveInsteadOfDelete,
  DeleteCloudWorkspaceFooter,
  DeleteCloudWorkspaceHeader
} from './DeleteCloudWorkspaceParts'

/** The one Orca Cloud workspace this dialog deletes, or null (a batch, or not a cloud workspace). */
function useCloudDeleteTarget(worktree: Worktree | null | undefined): Worktree | null {
  const isCloud = useIsCloudWorkspace(worktree?.id)
  return isCloud && worktree ? worktree : null
}

/** An Orca Cloud workspace gets its own heading (a batch has no targetName). */
export function DeleteWorktreeDialogHeading({
  dirtyCounts,
  ...props
}: React.ComponentProps<typeof LocalDeleteWorktreeDialogHeading> & {
  dirtyCounts: React.ComponentProps<typeof DeleteCloudWorkspaceHeader>['dirtyCounts']
}): React.JSX.Element {
  const cloud = useCloudDeleteTarget(props.targetName === undefined ? null : props.worktree)
  return cloud ? (
    <DeleteCloudWorkspaceHeader worktree={cloud} dirtyCounts={dirtyCounts} />
  ) : (
    <LocalDeleteWorktreeDialogHeading {...props} />
  )
}

/** The cloud heading already says what is at stake; no local changes summary under it. */
export function DeleteWorktreeChangesSummary(
  props: React.ComponentProps<typeof LocalDeleteWorktreeChangesSummary>
): React.JSX.Element | null {
  const cloud = useCloudDeleteTarget(props.worktree)
  return cloud ? null : <LocalDeleteWorktreeChangesSummary {...props} />
}

/** Cloud: Archive on the left, then Cancel and Delete (the dialog is the consent: an asleep
 *  sandbox is deleted without waking it). Everything else keeps the dialog's own footer. */
export function DeleteWorktreeDialogFooter({
  cloud: cloudDelete,
  ...props
}: React.ComponentProps<typeof LocalDeleteWorktreeDialogFooter> & {
  /** The single target (null for a batch) and the dialog's forced delete. */
  cloud: { target: Worktree | null; onDelete: () => void }
}): React.JSX.Element {
  const closeModal = appStoreActions.closeModal
  const cloud = useCloudDeleteTarget(cloudDelete.target)
  if (!cloud) {
    return <LocalDeleteWorktreeDialogFooter {...props} />
  }
  return (
    <DeleteCloudWorkspaceFooter
      workspaceId={cloud.id}
      isDeleting={props.isDeleting}
      onArchive={() => archiveInsteadOfDelete(cloud, closeModal)}
      onDelete={cloudDelete.onDelete}
    />
  )
}
